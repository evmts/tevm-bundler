#!/usr/bin/env node
// Side-by-side benchmark on identical input. A contender whose output differs from the reference is
// reported as different and gets no timing.
//   node bench/run.mjs [--today FILE.node] [--improved FILE.node] [--rounds 25] [--json FILE]
// Every sample is a new process. Contenders run in a new random order each round. Each one loads through
// the entry point that its design ships, not by opening the binary directly.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
	cpSync,
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, loadavg, release, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)

// ---------------------------------------------------------------- contenders

/** Each loader returns `(path, code) => Map | Promise<Map>`. */
const loaders = {
	reference: async ({ reference }) => {
		const { moduleFactory } = await import(pathToFileURL(path.join(reference, 'src/index.js')).href)
		const { runSync } = await import(
			createRequire(`${reference}/`).resolve('effect/Effect').replace('/dist/cjs/', '/dist/esm/')
		)
		const fao = { readFileSync, existsSync }
		return (file, code) => runSync(moduleFactory(file, code, {}, [], fao, true))
	},
	today: ({ today }) => {
		const { moduleFactoryJs } = require(today)
		return async (file, code) => new Map(Object.entries(await moduleFactoryJs(file, code, [], [])))
	},
	improved: ({ improved }) => {
		const { backend, moduleFactorySync } = require(improved)
		if (backend.name !== 'native') throw new Error(backend.reason)
		return (file, code) => moduleFactorySync(file, code, [], [])
	},
	'candidate-js': () => {
		process.env['TEVM_RESOLUTIONS_BACKEND'] = 'js'
		const { moduleFactorySync } = require('../index.js')
		return (file, code) => moduleFactorySync(file, code, {}, [])
	},
	candidate: () => {
		const { backend, moduleFactorySync } = require('../index.js')
		if (backend.name !== 'native') throw new Error(backend.reason)
		return (file, code) => moduleFactorySync(file, code, {}, [])
	},
}

const digest = (maps) => {
	const hash = createHash('sha256')
	for (const map of maps) {
		const modules = [...map].map(([id, { rawCode, code, importedIds }]) => [id, rawCode, code, importedIds])
		hash.update(JSON.stringify(modules.sort(([a], [b]) => (a < b ? -1 : 1))))
	}
	return hash.digest('hex').slice(0, 16)
}

const child = async ({ contender, entries, repeat, options }) => {
	const cpu = process.cpuUsage()
	const start = performance.now()
	const resolve = await loaders[contender](options)
	const load = performance.now() - start
	const results = []
	for (const entry of entries) results.push(await resolve(entry, readFileSync(entry, 'utf8')))
	const cold = performance.now() - start
	const { user, system } = process.cpuUsage(cpu)
	const { maxRSS } = process.resourceUsage()
	// The same graph again, each time with a new character in the entry file, as an editor would ask for it.
	const [entry] = entries
	const code = readFileSync(entry, 'utf8')
	const edits = []
	for (let i = 0; i < repeat; i++) {
		const text = `${code}// ${i}`
		const before = performance.now()
		await resolve(entry, text)
		edits.push(performance.now() - before)
	}
	const settled = edits.slice(repeat >> 1).sort((a, b) => a - b)
	const modules = results.reduce((sum, map) => sum + map.size, 0)
	console.log(
		JSON.stringify({
			load,
			cold,
			cpu: (user + system) / 1000,
			rss: maxRSS / 1024,
			edit: settled[settled.length >> 1],
			modules,
			digest: digest(results),
		}),
	)
}

// ------------------------------------------------------------------- harness

const main = () => {
	const text = { type: 'string' }
	const { values } = parseArgs({
		options: { today: text, improved: text, rounds: { ...text, default: '25' }, json: text },
	})
	const rounds = Number(values.rounds)
	const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'solgraph-bench-')))
	const dependencies = realpathSync(path.join(here, 'node_modules'))

	// The reference runs from a copy whose dependencies resolve normally, without test hooks.
	const reference = path.join(work, 'reference')
	cpSync(path.join(here, '../../packages/resolutions/src'), path.join(reference, 'src'), { recursive: true })
	writeFileSync(path.join(reference, 'package.json'), '{"type":"module"}')
	symlinkSync(dependencies, path.join(reference, 'node_modules'))

	// A real directory tree: today's Rust reports different module ids through symlinks.
	const project = path.join(work, 'project')
	cpSync(
		path.join(dependencies, '@openzeppelin/contracts'),
		path.join(project, 'node_modules/@openzeppelin/contracts'),
		{ recursive: true },
	)
	cpSync(path.join(here, 'bench/Vault.sol'), path.join(project, 'src/Vault.sol'))
	const library = globSync('**/*.sol', { cwd: path.join(project, 'node_modules/@openzeppelin/contracts') })

	// Adverse scale: 2000 modules of about 4 KB with cycles and three imports each.
	const large = path.join(work, 'large')
	mkdirSync(large)
	const filler =
		'    /// @dev An important note that mentions the word import many times over, as NatSpec does.\n'.repeat(40)
	for (let i = 0; i < 2000; i++) {
		const imports = [i + 1, i * 2 + 1, i * 7 + 3]
			.map((n) => `import {M${n % 2000}} from "./M${n % 2000}.sol";\n`)
			.join('')
		writeFileSync(
			path.join(large, `M${i}.sol`),
			`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${imports}contract M${i} {\n${filler}}\n`,
		)
	}

	const workloads = {
		'one contract (46 modules)': { entries: [path.join(project, 'src/Vault.sol')], repeat: 60, rounds },
		'every OpenZeppelin contract': {
			entries: library.map((file) => path.join(project, 'node_modules/@openzeppelin/contracts', file)),
			repeat: 0,
			rounds: Math.ceil(rounds / 3),
		},
		'2000-module project': { entries: [path.join(large, 'M0.sol')], repeat: 8, rounds: Math.ceil(rounds / 3) },
	}
	const options = { reference }
	const platform = `linux-${process.arch}-gnu`
	if (values.today) {
		options.today = path.join(work, 'today')
		mkdirSync(options.today)
		for (const file of ['index.js', 'package.json']) {
			cpSync(path.join(here, '../../packages/resolutions-rs', file), path.join(options.today, file))
		}
		cpSync(values.today, path.join(options.today, `tevm_resolutions_rs.${platform}.node`))
	}
	if (values.improved) {
		options.improved = path.join(work, 'improved')
		const core = path.join(options.improved, `node_modules/current-stack-${platform}`)
		mkdirSync(core, { recursive: true })
		for (const file of ['current-stack/index.js', 'graph.js']) {
			cpSync(path.join(here, file), path.join(options.improved, path.basename(file)))
		}
		writeFileSync(path.join(options.improved, 'package.json'), '{"name":"current-stack","main":"index.js"}')
		writeFileSync(path.join(core, 'package.json'), '{"main":"core.node"}')
		cpSync(values.improved, path.join(core, 'core.node'))
	}
	const contenders = Object.keys(loaders).filter((name) => name.startsWith('candidate') || options[name])
	const report = {
		machine: {
			cpu: cpus()[0]?.model,
			cores: cpus().length,
			arch: process.arch,
			kernel: release(),
			node: process.version,
			load: loadavg(),
		},
		workloads: {},
	}
	const quantile = (values, q) =>
		values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]
	for (const [name, { entries, repeat, rounds: count }] of Object.entries(workloads)) {
		const samples = Object.fromEntries(contenders.map((contender) => [contender, []]))
		for (let round = -1; round < count; round++) {
			const order = contenders.map((contender) => [Math.random(), contender]).sort(([a], [b]) => a - b)
			for (const [, contender] of order) {
				const job = JSON.stringify({ contender, entries, repeat, options })
				const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child'], {
					input: job,
					encoding: 'utf8',
				})
				if (run.status !== 0) {
					if (contender === 'reference') throw new Error(run.stderr)
					samples[contender].push({
						digest: `failed: ${run.stderr.split('\n').find((line) => /^\w*Error/.test(line)) ?? run.signal}`,
					})
				} else if (round >= 0) samples[contender].push(JSON.parse(run.stdout)) // the first round warms the page cache
			}
		}
		console.log(`\n${name}: ${samples.reference[0].modules} modules returned, ${count} processes per contender`)
		console.log('contender      cold ms p50 [p25, p75]    of it load   cpu ms p50   next edit ms   peak MiB')
		report.workloads[name] = {}
		for (const contender of contenders) {
			const runs = samples[contender]
			const wrong = runs.find((run) => run.digest !== samples.reference[0].digest)
			if (wrong) {
				console.log(`${contender.padEnd(13)}  no timing, output differs from the reference (${wrong.digest})`)
				report.workloads[name][contender] = 'different output'
				continue
			}
			const pick = (key, q = 0.5) =>
				quantile(
					runs.map((run) => run[key] ?? 0),
					q,
				)
			const row = {
				n: count,
				load: pick('load'),
				cold: pick('cold'),
				p25: pick('cold', 0.25),
				p75: pick('cold', 0.75),
				cpu: pick('cpu'),
				edit: pick('edit'),
				rss: pick('rss'),
			}
			report.workloads[name][contender] = row
			const range = `${row.cold.toFixed(1)} [${row.p25.toFixed(1)}, ${row.p75.toFixed(1)}]`
			const edit = repeat ? row.edit.toFixed(2) : '-'
			console.log(
				`${contender.padEnd(13)}  ${range.padEnd(26)}${row.load.toFixed(1).padEnd(13)}${row.cpu.toFixed(1).padEnd(13)}${edit.padEnd(15)}${row.rss.toFixed(0)}`,
			)
		}
	}
	console.log(`\nmachine ${JSON.stringify(report.machine)}`)
	if (values.json) writeFileSync(values.json, `${JSON.stringify(report, null, '\t')}\n`)
}

if (process.argv.includes('--child')) await child(JSON.parse(readFileSync(0, 'utf8')))
else main()
