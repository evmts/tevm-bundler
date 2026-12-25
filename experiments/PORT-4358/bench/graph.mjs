// Compares the time to build an import graph on identical input.
//
//   node bench/graph.mjs --native <addon.node> --ts <packages/resolutions/src/index.js> \
//     --sources <node_modules> [--rounds 30] [--json out.json]
//
// --sources is a node_modules directory that holds @openzeppelin/contracts and
// @openzeppelin/contracts-upgradeable. --native and --ts are optional, so the same command runs on
// a Mac without them. Every implementation must return the same graph before anything is timed.

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)
const candidatePath = fileURLToPath(new URL('../src/index.cjs', import.meta.url))
const candidate = require(candidatePath)
const { scanImports } = require('../src/scan.cjs')

const { values: options } = parseArgs({
	options: {
		json: { type: 'string' },
		native: { type: 'string' },
		rounds: { type: 'string', default: '30' },
		sources: { type: 'string' },
		ts: { type: 'string' },
	},
})
const rounds = Number(options.rounds)
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-bench-')))

const write = (name, text) => {
	const file = path.join(root, name)
	fs.mkdirSync(path.dirname(file), { recursive: true })
	fs.writeFileSync(file, text)
	return file
}

const CHAIN = 500
const HEADER = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const collect = (directory) =>
	fs.readdirSync(directory, { withFileTypes: true }).flatMap((item) => {
		const file = path.join(directory, item.name)
		return item.isDirectory() ? collect(file) : file.endsWith('.sol') ? [file] : []
	})

const workload = (name, entryName, code, remappings = []) => ({ name, entry: write(entryName, code), code, remappings })

const createWorkloads = () => {
	const workloads = []
	write('small/Base.sol', `${HEADER}contract Base { uint256 public v; }\n`)
	write('small/Ownable.sol', `${HEADER}import "./Base.sol";\ncontract Ownable is Base {}\n`)
	workloads.push(
		workload(
			'3 small files',
			'small/Token.sol',
			`${HEADER}import "./Base.sol";\nimport "./Ownable.sol";\ncontract Token is Ownable {}\n`,
		),
	)
	for (let i = 0; i < CHAIN; i++) {
		write(`chain/${i}.sol`, `${HEADER}${i < CHAIN - 1 ? `import "./${i + 1}.sol";\n` : ''}contract C${i} {}\n`)
	}
	workloads.push(workload(`${CHAIN}-file chain`, 'chain/Entry.sol', `${HEADER}import "./0.sol";\n`))
	// Adverse for the candidate: the last word of a large file is `import`, so all of it is lexed.
	const functions = Array.from(
		{ length: 9000 },
		(_, i) =>
			`	/// @dev Returns "${i}" squared.\n	function f${i}(uint256 a) public pure returns (uint256) { return a * ${i}; }\n`,
	).join('')
	workloads.push(
		workload(
			'one 1 MB file, worst case for the candidate',
			'large/Large.sol',
			`${HEADER}contract Large {\n${functions}}\n// the end of the import\n`,
		),
	)
	if (options.sources) {
		// A copy, not a link: the TypeScript resolver keeps link paths and the Rust one resolves them.
		const scope = path.join(root, 'app/node_modules/@openzeppelin')
		for (const name of ['contracts', 'contracts-upgradeable']) {
			fs.cpSync(path.join(options.sources, '@openzeppelin', name), path.join(scope, name), { recursive: true })
		}
		const everything = (directory, prefix) =>
			HEADER +
			collect(directory)
				.map((file) => `import "${prefix}${path.relative(directory, file)}";\n`)
				.join('')
		const contracts = path.join(scope, 'contracts')
		workloads.push(
			workload(
				'ERC-20 token on OpenZeppelin',
				'app/src/Token.sol',
				`${HEADER}import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";\nimport {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";\n`,
			),
			workload('all of OpenZeppelin', 'app/src/All.sol', everything(contracts, '@openzeppelin/contracts/')),
			workload(
				'all of OpenZeppelin Upgradeable',
				'app/src/Upgradeable.sol',
				everything(path.join(scope, 'contracts-upgradeable'), '@openzeppelin/contracts-upgradeable/'),
			),
			workload('all of OpenZeppelin, remapped', 'remapped/All.sol', everything(contracts, '@oz/'), [
				['@oz/', `${contracts}/`],
			]),
		)
	}
	return workloads
}

const loadReference = async (file) => {
	const url = pathToFileURL(path.resolve(file))
	const { moduleFactory } = await import(url)
	const { runPromise } = await import(pathToFileURL(createRequire(url).resolve('effect/Effect')))
	const access = {
		exists: async (name) => fs.existsSync(name),
		existsSync: fs.existsSync,
		readFile: (name, encoding) => fs.promises.readFile(name, encoding),
		readFileSync: fs.readFileSync,
	}
	return (sync) => async (entry, code, remappings) =>
		Object.fromEntries(await runPromise(moduleFactory(entry, code, Object.fromEntries(remappings), [], access, sync)))
}

const median = (numbers) => numbers.sort((a, b) => a - b)[numbers.length >> 1]
const summary = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	const at = (q) => Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(3))
	return { median: at(0.5), p10: at(0.1), p90: at(0.9), min: at(0), samples: sorted.length }
}

// Reading a character flattens a string that was built from pieces, so its cost is not hidden.
const consume = (graph) => {
	let sum = 0
	for (const id in graph) sum += graph[id].code.charCodeAt(graph[id].code.length >> 1) + graph[id].rawCode.length
	return sum
}
const canonical = (graph) =>
	JSON.stringify(
		Object.keys(graph)
			.sort()
			.map((id) => [id, graph[id].code, graph[id].rawCode, graph[id].importedIds]),
	)

const time = async (implementation, { entry, code, remappings }) => {
	const start = performance.now()
	consume(await implementation(entry, code, remappings))
	return performance.now() - start
}

// Longest gap between event loop turns while one graph is built.
const longestStall = async (implementation, { entry, code, remappings }) => {
	let last = performance.now()
	let longest = 0
	let running = true
	const turn = () => {
		const now = performance.now()
		longest = Math.max(longest, now - last)
		last = now
		if (running) setImmediate(turn)
	}
	await new Promise((resolve) => setImmediate(resolve))
	last = performance.now()
	setImmediate(turn)
	await implementation(entry, code, remappings)
	await new Promise((resolve) => setImmediate(resolve))
	running = false
	return Math.max(longest, performance.now() - last)
}

const dropFromPageCache = (files) =>
	execFileSync(
		'python3',
		[
			'-I',
			'-c',
			'import os,sys\nfor f in sys.stdin.read().split("\\0"):\n  d=os.open(f,os.O_RDONLY); os.posix_fadvise(d,0,0,os.POSIX_FADV_DONTNEED); os.close(d)',
		],
		{ input: files.join('\0') },
	)

const interleave = async (implementations, count, measure) => {
	const samples = Object.fromEntries(Object.keys(implementations).map((name) => [name, []]))
	for (let round = 0; round < count; round++) {
		const names = Object.keys(implementations)
		if (round % 2) names.reverse()
		for (const name of names) samples[name].push(await measure(implementations[name], name))
	}
	return Object.fromEntries(Object.entries(samples).map(([name, list]) => [name, summary(list)]))
}

const workloads = createWorkloads()
const implementations = {}
if (options.native) {
	const native = require(path.resolve(options.native))
	implementations.original = (entry, code, remappings) => native.moduleFactoryJs(entry, code, remappings, [])
}
if (options.ts) {
	const reference = await loadReference(options.ts)
	implementations['typescript async'] = reference(false)
	implementations['typescript sync'] = reference(true)
}
implementations.candidate = (entry, code, remappings) => candidate.moduleFactoryJs(entry, code, remappings, [])

const report = {
	platform: `${process.platform} ${process.arch}`,
	node: process.version,
	cpu: os.cpus()[0]?.model,
	unit: 'milliseconds',
	workloads: [],
}

for (const load of workloads) {
	const graphs = {}
	for (const [name, run] of Object.entries(implementations)) {
		graphs[name] = await run(load.entry, load.code, load.remappings)
		if (canonical(graphs[name]) !== canonical(graphs.candidate ?? graphs[Object.keys(graphs)[0]])) {
			throw new Error(`${name} returned a different graph for ${load.name}`)
		}
	}
	const modules = Object.values(graphs.candidate)
	const result = {
		name: load.name,
		modules: modules.length,
		kilobytes: Math.round(modules.reduce((sum, { rawCode }) => sum + rawCode.length, 0) / 1024),
	}
	for (const run of Object.values(implementations)) {
		const until = performance.now() + 400
		for (let i = 0; i < 3 || performance.now() < until; i++) await time(run, load)
	}
	result.warm = await interleave(implementations, rounds, (run) => time(run, load))
	// Lexing alone. A faster lexer in WebAssembly, native code or a GPU could save at most this much.
	const lexing = () => {
		const start = performance.now()
		for (const { rawCode } of modules) scanImports(rawCode)
		return performance.now() - start
	}
	result.lexingOnly = await interleave({ candidate: lexing }, rounds, lexing)
	result.stall = await interleave(implementations, Math.min(rounds, 15), (run) => longestStall(run, load))
	if (process.platform === 'linux') {
		const files = modules.map(({ id }) => id)
		result.pageCacheDropped = await interleave(implementations, 8, (run) => {
			dropFromPageCache(files)
			return time(run, load)
		})
	}
	report.workloads.push(result)
}

// A fresh process: start Node, load the package, build one graph.
const first = workloads.find(({ name }) => name.startsWith('ERC-20')) ?? workloads[0]
const inFreshProcess = (load) => {
	const script = `${load}.then(async (run) => { const g = await run(); if (Object.keys(g).length < 3) process.exit(1) })`
	const start = performance.now()
	const { status, stderr } = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
	const elapsed = performance.now() - start
	if (status !== 0) throw new Error(stderr)
	return elapsed
}
const call = (file) =>
	`Promise.resolve(() => require(${JSON.stringify(file)}).moduleFactoryJs(${JSON.stringify(first.entry)}, ${JSON.stringify(first.code)}, [], []))`
const processes = { 'node alone': 'Promise.resolve(() => ({ a: 1, b: 1, c: 1 }))', candidate: call(candidatePath) }
if (options.native) processes.original = call(path.resolve(options.native))
report.freshProcess = { workload: first.name, ...(await interleave(processes, rounds, inFreshProcess)) }

for (const result of report.workloads) {
	console.log(`\n${result.name} (${result.modules} modules, ${result.kilobytes} KB)`)
	for (const phase of ['warm', 'lexingOnly', 'pageCacheDropped', 'stall']) {
		for (const [name, s] of Object.entries(result[phase] ?? {})) {
			console.log(
				`  ${phase.padEnd(17)}${name.padEnd(18)}${s.median.toFixed(2).padStart(9)} ms  (p10 ${s.p10.toFixed(2)}, p90 ${s.p90.toFixed(2)})`,
			)
		}
	}
}
console.log(`\nfresh process, ${report.freshProcess.workload}`)
for (const name of Object.keys(processes)) {
	const s = report.freshProcess[name]
	console.log(
		`  ${name.padEnd(18)}${s.median.toFixed(1).padStart(8)} ms  (p10 ${s.p10.toFixed(1)}, p90 ${s.p90.toFixed(1)})`,
	)
}
if (options.json) fs.writeFileSync(options.json, `${JSON.stringify(report, null, '\t')}\n`)
if (Object.keys(implementations).includes('original')) {
	const ratios = report.workloads.map(({ warm }) => warm.candidate.median / warm.original.median)
	console.log(
		`\ncandidate / original, median over workloads: ${median(ratios).toFixed(2)}, worst: ${Math.max(...ratios).toFixed(2)}`,
	)
}
