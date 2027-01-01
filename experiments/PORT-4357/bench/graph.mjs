// Times the import graph on identical input for the portable engine, the native addon
// and the JavaScript reference. Every workload first checks that the results are equal.
//
//   node bench/graph.mjs --corpus <dir with node_modules/@openzeppelin/contracts>
//                        [--native <dir with index.js and the .node file>]
//                        [--reference <packages/resolutions with its dependencies>]
//                        [--rounds 21] [--work <empty dir for generated sources>]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
	options: {
		corpus: { type: 'string' },
		native: { type: 'string' },
		reference: { type: 'string' },
		rounds: { type: 'string', default: '21' },
		work: { type: 'string' },
		child: { type: 'string' },
		entry: { type: 'string' },
	},
})
const require = createRequire(import.meta.url)
const portablePath = fileURLToPath(new URL('../src/index.cjs', import.meta.url))

/** @returns {Promise<(entry: string, code: string) => Promise<Record<string, any>>>} */
async function load(name) {
	if (name === 'portable') return require(portablePath).moduleFactoryJs
	if (name === 'native') return require(path.resolve(args.native, 'index.js')).moduleFactoryJs
	const root = path.resolve(args.reference)
	const { moduleFactory } = await import(pathToFileURL(path.join(root, 'src/index.js')).href)
	const effect = await import(
		pathToFileURL(createRequire(path.join(root, 'src/index.js')).resolve('effect/Effect')).href
	)
	const { runSync } = effect.default ?? effect
	return async (entry, code) => Object.fromEntries(runSync(moduleFactory(entry, code, {}, [], fs, true)))
}

if (args.child) {
	// A new process: loading, first call and every compilation the engine needs on the way.
	const start = performance.now()
	const run = await load(args.child)
	const modules = await run(args.entry, fs.readFileSync(args.entry, 'utf8'))
	process.stdout.write(JSON.stringify({ ms: performance.now() - start, modules: Object.keys(modules).length }))
	process.exit(0)
}

const rounds = Number(args.rounds)
const work = path.resolve(args.work ?? fs.mkdtempSync(path.join(os.tmpdir(), 'port-4357-')))
fs.mkdirSync(work, { recursive: true })
const names = ['portable', ...(args.native ? ['native'] : []), ...(args.reference ? ['reference'] : [])]
const engines = new Map()
for (const name of names) engines.set(name, await load(name))
const { ImportGraph } = require(portablePath)
const { scanImports } = require('../src/scan.cjs')

const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))]
const summary = (list) => ({
	median: Number(quantile(list, 0.5).toFixed(3)),
	p10: Number(quantile(list, 0.1).toFixed(3)),
	p90: Number(quantile(list, 0.9).toFixed(3)),
})

/** Writes a file once; a second run with the same --work reuses it. */
function write(file, text) {
	fs.mkdirSync(path.dirname(file), { recursive: true })
	if (!fs.existsSync(file)) fs.writeFileSync(file, text)
	return file
}

const pragma = 'pragma solidity ^0.8.20;\n'
const workloads = {}
if (args.corpus) {
	const root = path.resolve(args.corpus)
	const contracts = path.join(root, 'node_modules/@openzeppelin/contracts')
	const files = fs.readdirSync(contracts, { recursive: true }).filter((file) => file.endsWith('.sol'))
	const imports = files.sort().map((file, i) => `import * as M${i} from "@openzeppelin/contracts/${file}";\n`)
	workloads['openzeppelin, every contract'] = write(path.join(root, 'AllContracts.sol'), pragma + imports.join(''))
	workloads['openzeppelin, one ERC20'] = write(
		path.join(root, 'OneToken.sol'),
		`${pragma}import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";\ncontract One is ERC20("One", "1") {}\n`,
	)
}
const importChildren = (children, last) =>
	pragma +
	children
		.filter((c) => c <= last)
		.map((c) => `import {C${c}} from "./C${c}.sol";\n`)
		.join('')
{
	const dir = path.join(work, 'wide')
	for (let i = 1; i <= 2000; i++) {
		const body = `contract C${i} {\n\tuint256 public value; // state kept by this contract\n}\n`
		write(path.join(dir, `C${i}.sol`), importChildren([2 * i, 2 * i + 1, 3 * i], 2000) + body)
	}
	workloads['generated, 2000 small files'] = path.join(dir, 'C1.sol')
}
{
	// The text `import` in the last comment of every file defeats the early stop of the scanner.
	const dir = path.join(work, 'late')
	const functions = Array.from(
		{ length: 700 },
		(_, n) => `\t/// @dev "quoted" text's apostrophe and code: x = y / z;\n\tfunction f${n}() external {}\n`,
	).join('')
	for (let i = 1; i <= 200; i++) {
		const body = `contract C${i} {\n${functions}}\n// import`
		write(path.join(dir, `C${i}.sol`), importChildren([2 * i, 2 * i + 1], 200) + body)
	}
	workloads['adverse, `import` ends 200 files of 60 KB'] = path.join(dir, 'C1.sol')
}

const canonical = (modules) =>
	JSON.stringify(
		Object.keys(modules)
			.sort()
			.map((id) => [id, modules[id].id, modules[id].rawCode, modules[id].code, modules[id].importedIds]),
	)

const report = {
	node: process.version,
	platform: `${process.platform}-${process.arch}`,
	cpu: `${os.cpus().length} x ${os.cpus()[0]?.model}`,
	rounds,
	unit: 'ms',
	workloads: {},
}
for (const [workload, entry] of Object.entries(workloads)) {
	const code = fs.readFileSync(entry, 'utf8')
	const results = new Map()
	for (const [name, run] of engines) results.set(name, await run(entry, code))
	const expected = canonical(results.get('portable'))
	const modules = Object.values(results.get('portable'))
	const row = {
		modules: modules.length,
		bytes: modules.reduce((sum, { rawCode }) => sum + Buffer.byteLength(rawCode), 0),
		equal: Object.fromEntries([...results].slice(1).map(([name, result]) => [name, canonical(result) === expected])),
		graph: {},
		cpu: {},
		newProcess: {},
	}
	const wall = Object.fromEntries(names.map((name) => [name, []]))
	const cpu = Object.fromEntries(names.map((name) => [name, []]))
	const first = Object.fromEntries(names.map((name) => [name, []]))
	const edit = { refresh: [], update: [] }
	const scan = []

	const graph = new ImportGraph()
	graph.build(entry)
	const target = [...graph.modules.keys()].at(-1)
	const source = graph.modules.get(target).rawCode
	for (let round = 0; round < rounds; round++) {
		// Rotating the order spreads other load on the machine over every engine.
		for (let i = 0; i < names.length; i++) {
			const name = names[(i + round) % names.length]
			const before = process.cpuUsage()
			const start = performance.now()
			await engines.get(name)(entry, code)
			wall[name].push(performance.now() - start)
			const used = process.cpuUsage(before)
			cpu[name].push((used.user + used.system) / 1000)
		}
		let start = performance.now()
		for (const { rawCode } of modules) scanImports(rawCode)
		scan.push(performance.now() - start)
		start = performance.now()
		graph.refresh()
		edit.refresh.push(performance.now() - start)
		start = performance.now()
		graph.update(target, `${source}\n// edit ${round}\n`)
		edit.update.push(performance.now() - start)
	}
	for (let round = 0; round < Math.min(rounds, 11); round++) {
		for (let i = 0; i < names.length; i++) {
			const name = names[(i + round) % names.length]
			const flags = ['corpus', 'native', 'reference'].flatMap((key) => (args[key] ? [`--${key}`, args[key]] : []))
			const out = execFileSync(process.execPath, [
				fileURLToPath(import.meta.url),
				...flags,
				'--child',
				name,
				'--entry',
				entry,
			])
			const { ms, modules: count } = JSON.parse(out.toString())
			if (count !== modules.length) throw new Error(`${name} found ${count} modules in a new process`)
			first[name].push(ms)
		}
	}
	for (const name of names) {
		row.graph[name] = summary(wall[name])
		row.cpu[name] = summary(cpu[name])
		row.newProcess[name] = summary(first[name])
	}
	row.scanOnly = summary(scan)
	row.afterOneEdit = { 'portable refresh': summary(edit.refresh), 'portable update': summary(edit.update) }
	report.workloads[workload] = row
	if (Object.values(row.equal).includes(false)) process.exitCode = 1
}
console.log(JSON.stringify(report, null, '\t'))
