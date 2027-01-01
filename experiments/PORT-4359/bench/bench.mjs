// Times the original addon, the TypeScript resolver and the portable package.
//
//   PORTABLE_PACKAGE=dist/freebsd-x64 ORIGINAL_ADDON=<.node> SOLIDITY_MODULES=<node_modules> \
//   [TS_RESOLVER=<@tevm/resolutions entry>] [ROUNDS=21] node bench/bench.mjs [scenario ...]
//
// Rounds are interleaved and rotate the order. Output is checked before timing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { entryFor, remappings, syntheticProject } from '../corpus.mjs'

const require = createRequire(import.meta.url)
const portablePath = resolve(process.env.PORTABLE_PACKAGE ?? 'dist/freebsd-x64')
const originalPath = process.env.ORIGINAL_ADDON && resolve(process.env.ORIGINAL_ADDON)
const modules = resolve(process.env.SOLIDITY_MODULES ?? 'node_modules')
const rounds = Number(process.env.ROUNDS ?? 21)
const wanted = process.argv.slice(2)

const implementations = { portable: require(portablePath) }
if (originalPath) implementations.original = require(originalPath)
if (process.env.TS_RESOLVER) {
	const entry = resolve(process.env.TS_RESOLVER)
	const { moduleFactory } = await import(pathToFileURL(entry))
	// The resolver loads the ES module build of effect, so this must be the same one.
	const effect = dirname(createRequire(entry).resolve('effect/package.json'))
	const { runPromise } = await import(pathToFileURL(join(effect, 'dist/esm/Effect.js')))
	const files = { readFile, readFileSync, existsSync }
	const asObject = (maps) => Object.fromEntries(maps.map(([prefix, target]) => [prefix, `${target}/`]))
	implementations.typescript = {
		moduleFactoryJs: (file, code, maps, libs) =>
			runPromise(moduleFactory(file, code, asObject(maps), libs, files, false)).then(Object.fromEntries),
	}
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
const summary = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	return Object.fromEntries([0.5, 0.25, 0.75].map((q) => [`p${q * 100}`, Number(quantile(sorted, q).toFixed(3))]))
}
const results = []
const report = (scenario, unit, samples) => {
	const row = { scenario, unit }
	for (const [name, values] of Object.entries(samples)) row[name] = summary(values)
	results.push(row)
	const cells = Object.entries(samples).map(([name]) => `${name} ${row[name].p50} [${row[name].p25}-${row[name].p75}]`)
	const ratio = row.original ? `  original/portable ${(row.original.p50 / row.portable.p50).toFixed(2)}x` : ''
	console.log(`${scenario} (${unit}): ${cells.join('  ')}${ratio}`)
}

const interleave = async (names, count, measure) => {
	const samples = Object.fromEntries(names.map((name) => [name, []]))
	for (let round = 0; round < count; round++) {
		for (let i = 0; i < names.length; i++) {
			const name = names[(round + i) % names.length]
			const value = await measure(name)
			if (round > 0) samples[name].push(value) // The first round only warms up.
		}
	}
	return samples
}

const names = Object.keys(implementations)
const addonNames = names.filter((name) => name !== 'typescript')
const maps = remappings(modules)
const scratch = mkdtempSync(join(tmpdir(), 'port-4359-bench-'))
const erc20 = join(modules, '@openzeppelin/contracts/token/ERC20/ERC20.sol')

const graphScenario = async (label, { file, code }) => {
	const run = (name) => implementations[name].moduleFactoryJs(file, code, maps, [])
	const expected = await run('portable')
	if (implementations.original) assert.deepEqual(await run('original'), expected)
	if (implementations.typescript) {
		// It also rewrites pragmas, so only the graph is comparable.
		const actual = await run('typescript')
		assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort())
	}
	const bytes = Object.values(expected).reduce((total, { rawCode }) => total + rawCode.length, 0)
	const title = `${label}: ${Object.keys(expected).length} modules, ${(bytes / 1e6).toFixed(2)} MB`
	const cpu = Object.fromEntries(names.map((name) => [name, []]))
	const wall = await interleave(names, rounds, async (name) => {
		const before = process.cpuUsage()
		const start = performance.now()
		await run(name)
		const ms = performance.now() - start
		const { user, system } = process.cpuUsage(before)
		cpu[name].push((user + system) / 1000)
		return ms
	})
	report(title, 'ms', wall)
	// The addon spreads its work over threads, so elapsed time hides part of it.
	report(`  CPU time of ${label}`, 'ms', cpu)
}

/** Runs one graph in a new process: load the package, resolve, exit. */
const coldRun = (name, { file, code }) => {
	const script = `
		const start = process.hrtime.bigint()
		const { moduleFactoryJs } = require(process.argv[1])
		moduleFactoryJs(process.argv[2], process.argv[3], JSON.parse(process.argv[4]), []).then(() => {
			const ms = Number(process.hrtime.bigint() - start) / 1e6
			process.stdout.write(JSON.stringify({ ms, mb: process.memoryUsage().rss / 2 ** 20 }))
		})`
	const path = name === 'original' ? originalPath : portablePath
	return JSON.parse(execFileSync(process.execPath, ['-e', script, path, file, code, JSON.stringify(maps)]))
}

const scenarios = {
	openzeppelin: () => graphScenario('OpenZeppelin', entryFor(modules, '@openzeppelin/contracts')),
	solady: () => graphScenario('Solady', entryFor(modules, 'solady')),
	erc20: () => graphScenario('One ERC20', { file: erc20, code: readFileSync(erc20, 'utf8') }),
	wide: () => graphScenario('Generated', syntheticProject(join(scratch, 'wide'), 2000, 2000)),
	big: () => graphScenario('One large file', syntheticProject(join(scratch, 'big'), 1, 8_000_000)),
	async single() {
		const code = readFileSync(erc20, 'utf8')
		const repeat = 200
		report(
			'resolveImportsJs on ERC20.sol',
			'us per call',
			await interleave(addonNames, rounds, async (name) => {
				const start = performance.now()
				for (let i = 0; i < repeat; i++) await implementations[name].resolveImportsJs(erc20, code, maps, [])
				return ((performance.now() - start) * 1000) / repeat
			}),
		)
	},
	async stall() {
		const { file, code } = entryFor(modules, '@openzeppelin/contracts')
		report(
			'longest event-loop stall during the OpenZeppelin graph',
			'ms',
			await interleave(names, rounds, async (name) => {
				let worst = 0
				let last = performance.now()
				let running = true
				const tick = () => {
					const now = performance.now()
					worst = Math.max(worst, now - last)
					last = now
					if (running) setImmediate(tick)
				}
				setImmediate(tick)
				await implementations[name].moduleFactoryJs(file, code, maps, [])
				await new Promise(setImmediate)
				running = false
				return worst
			}),
		)
	},
	async cold() {
		const projects = {
			'one ERC20': { file: erc20, code: readFileSync(erc20, 'utf8') },
			OpenZeppelin: entryFor(modules, '@openzeppelin/contracts'),
		}
		for (const [label, project] of Object.entries(projects)) {
			const memory = Object.fromEntries(addonNames.map((name) => [name, []]))
			const load = await interleave(addonNames, rounds, async (name) => {
				const { ms, mb } = coldRun(name, project)
				memory[name].push(mb)
				return ms
			})
			report(`new process: load package and resolve ${label}`, 'ms', load)
			report('  resident memory after it', 'MB', memory)
		}
	},
}

console.log(`node ${process.version} ${process.platform}-${process.arch}, ${cpus()[0].model}, ${rounds - 1} rounds`)
for (const name of wanted.length > 0 ? wanted : Object.keys(scenarios)) await scenarios[name]()
console.log(JSON.stringify(results))
