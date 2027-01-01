/**
 * Benchmark for `@tevm/runtime-rs` users on macOS x64: Intel Macs, and x64 Node under Rosetta.
 *
 * Elsewhere it still runs, as a CPU reference: the report then says so and gives no verdict.
 *
 *   node bench/macosX64.mjs [--today today.node] [--lean lean.node]
 *                           [--artifacts solc-contracts.json] [--rounds 20] [--out report.json]
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { generateContractModule, generateDeclarations, generateRuntimeJs } from '../src/index.js'
import { compileMarket, createRandom, wideContract } from '../test/support/artifacts.mjs'
import { loadReference, ts } from '../test/support/dependencies.mjs'
import { openEditor, typecheck } from '../test/support/typescript.mjs'

const { values: options } = parseArgs({
	options: {
		today: { type: 'string' },
		lean: { type: 'string' },
		artifacts: { type: 'string' },
		rounds: { type: 'string', default: '20' },
		out: { type: 'string' },
	},
})
const rounds = Math.max(5, Number(options.rounds))
const contractPackage = '@tevm/contract'

const sysctl = (name) => {
	try {
		return execFileSync('sysctl', ['-n', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
	} catch {
		return undefined
	}
}
const onTarget = process.platform === 'darwin' && process.arch === 'x64'
const translated = onTarget && sysctl('sysctl.proc_translated') === '1'
const environment = {
	host: onTarget
		? translated
			? 'darwin-x64 under Rosetta'
			: 'darwin-x64 on Intel'
		: `CPU reference on ${process.platform}-${process.arch}, NOT a macOS x64 measurement`,
	cpu: os.cpus()[0]?.model,
	osRelease: os.release(),
	node: process.version,
	typescript: ts.version,
	loadAverageBefore: os.loadavg().map((load) => Number(load.toFixed(2))),
}

const summarize = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	const at = (q) =>
		Number(/** @type {number} */ (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]).toFixed(3))
	return { n: sorted.length, median: at(0.5), p10: at(0.1), p90: at(0.9) }
}
const random = createRandom(0x4369)
const shuffled = (items) =>
	items
		.map((item) => ({ item, order: random.next() }))
		.sort((a, b) => a.order - b.order)
		.map(({ item }) => item)

/** Runs each variant once per round in a fresh order, so load drift hits all of them alike. */
const interleave = async (variants, count, warmup, run) => {
	const samples = Object.fromEntries(Object.keys(variants).map((name) => [name, { ms: [], cpuMs: [] }]))
	for (let round = -warmup; round < count; round++) {
		for (const name of shuffled(Object.keys(variants))) {
			const { ms, cpuMs } = await run(variants[name], round, name)
			if (round < 0) continue
			samples[name].ms.push(ms)
			samples[name].cpuMs.push(cpuMs)
		}
	}
	return Object.fromEntries(
		Object.entries(samples).map(([name, { ms, cpuMs }]) => [name, { wallMs: summarize(ms), cpuMs: summarize(cpuMs) }]),
	)
}
const timed = (work) => {
	const cpu = process.cpuUsage()
	const start = performance.now()
	const result = work()
	const ms = performance.now() - start
	const { user, system } = process.cpuUsage(cpu)
	return { ms, cpuMs: (user + system) / 1000, result }
}

const load = createRequire(import.meta.url)
const native = Object.fromEntries(
	['today', 'lean'].flatMap((name) =>
		options[name] ? [[name, load(path.resolve(options[name])).generateRuntimeJs]] : [],
	),
)
const reference = await loadReference()
const market = compileMarket(true)
const corpus = {
	Market: market,
	Wide100: { Wide100: wideContract(100) },
	Wide300: { Wide300: wideContract(300) },
	...(options.artifacts ? { Artifacts: JSON.parse(readFileSync(options.artifacts, 'utf8')) } : {}),
}

// Parity gate: no timings unless the generators that promise the documented text print it.
let parityChecks = 0
for (const [label, artifacts] of Object.entries(corpus)) {
	const json = JSON.stringify(artifacts)
	for (const moduleType of ['ts', 'mjs', 'cjs']) {
		const expected = reference(artifacts, moduleType, true, contractPackage)
		const candidates = {
			ahead: generateContractModule(artifacts, moduleType, true, contractPackage),
			...(native['lean'] ? { lean: native['lean'](json, moduleType, true, contractPackage) } : {}),
		}
		for (const [name, actual] of Object.entries(candidates)) {
			parityChecks++
			if (actual !== expected) throw new Error(`${name} differs from @tevm/runtime for ${label} ${moduleType}`)
		}
	}
}

// 1. What the developer waits for: completions and errors after each edit to a file that imports a contract.
const editor = {}
for (const [label, artifacts] of Object.entries(corpus)) {
	const name = /** @type {string} */ (Object.keys(artifacts)[0])
	const reader = artifacts[name].abi.find((item) => /view|pure/.test(item.stateMutability)).name
	const head = `import { ${name} } from './Contract.sol'\nconst contract = ${name}.withAddress('0x0000000000000000000000000000000000000001')\n`
	const completing = (edit) => `${head}const edit = ${1000 + edit}\ncontract.read.\n`
	const checking = (edit) =>
		`${head}export const edit = ${1000 + edit}\nexport const used = contract.read.${reader}.functionName\n`
	const declarations = {
		today: reference(artifacts, 'dts', true, contractPackage),
		...(native['today']
			? { todayNative: native['today'](JSON.stringify(artifacts), 'dts', true, contractPackage) }
			: {}),
		ahead: generateDeclarations(artifacts, true, contractPackage),
		// No contract types at all, but the same imports: what `@tevm/contract` itself costs to load and bind.
		floor: `import type { Contract } from '${contractPackage}'\nexport declare const ${name}: any\nexport type Unused = Contract<'X', readonly []>\n`,
	}
	const editors = Object.fromEntries(
		Object.entries(declarations).map(([variant, text]) => [variant, openEditor(text, completing(0))]),
	)
	const functions = new Set(
		artifacts[name].abi.filter((item) => /view|pure/.test(item.stateMutability)).map((item) => item.name),
	)
	const completions = await interleave(editors, rounds, 3, ({ service, user, edit }, round, variant) => {
		const text = completing(round + 10)
		edit(text)
		const sample = timed(() => service.getCompletionsAtPosition(user, text.lastIndexOf('.') + 1, undefined))
		const found = new Set(sample.result?.entries.map((entry) => entry.name))
		if (variant !== 'floor' && ![...functions].every((entry) => found.has(entry)))
			throw new Error(`${variant}: missing completions`)
		return sample
	})
	const errors = await interleave(editors, rounds, 3, ({ service, user, edit }, round, variant) => {
		edit(checking(round + 10))
		const sample = timed(() => service.getSemanticDiagnostics(user))
		if (sample.result.length) throw new Error(`${variant}: unexpected diagnostics`)
		return sample
	})
	const work = Object.fromEntries(
		Object.entries(declarations).map(([variant, text]) => {
			const { instantiations, types } = typecheck({
				'Contract.sol.d.ts': text,
				'user.ts': checking(0).replace('./Contract.sol', './Contract.sol.js'),
			})
			return [variant, { instantiations, types, declarationBytes: text.length }]
		}),
	)
	editor[label] = {
		contract: name,
		abiItems: artifacts[name].abi.length,
		completionsAfterEdit: completions,
		errorsAfterEdit: errors,
		checkerWork: work,
	}
}

// 2. Fresh process: load a generator and make one call.
const directory = mkdtempSync(path.join(os.tmpdir(), 'port-4369-'))
const artifactsPath = path.join(directory, 'artifacts.json')
writeFileSync(artifactsPath, JSON.stringify(market))
const child = fileURLToPath(new URL('firstCall.mjs', import.meta.url))
const starts = {
	...(options.today ? { today: ['native', path.resolve(options.today)] } : {}),
	...(options.lean ? { lean: ['native', path.resolve(options.lean)] } : {}),
	reference: ['reference', '-'],
	ahead: ['ahead', '-'],
}
const digests = {}
const firstCall = await interleave(starts, rounds, 1, ([variant, location], _, name) => {
	const sample = JSON.parse(
		execFileSync(process.execPath, [child, variant, location, artifactsPath], { encoding: 'utf8' }),
	)
	digests[name] = sample.digest
	return sample
})
if (digests['ahead'] !== digests['reference']) throw new Error('First-call output differs from @tevm/runtime')

// 3. Warm code generation, from the form each generator accepts. The pipeline holds parsed artifacts.
const codegen = {}
for (const [label, artifacts] of Object.entries(corpus)) {
	const json = JSON.stringify(artifacts)
	for (const moduleType of ['mjs', 'dts']) {
		const variants = {
			...Object.fromEntries(
				Object.entries(native).map(([name, run]) => [
					name,
					() => run(JSON.stringify(artifacts), moduleType, true, contractPackage),
				]),
			),
			reference: () => reference(artifacts, moduleType, true, contractPackage),
			ahead: () => generateContractModule(artifacts, moduleType, true, contractPackage),
			aheadFromJson: () => generateRuntimeJs(json, moduleType, true, contractPackage),
		}
		// Encoding forces V8 to flatten the string, as writing or parsing the module would.
		codegen[`${label} ${moduleType}`] = await interleave(variants, rounds * 5, 40, (run) =>
			timed(() => Buffer.byteLength(run())),
		)
	}
}

/**
 * The switch thresholds, evaluated on macOS x64 only. The editor limits are relative because that
 * wait repeats on every edit. The first call happens once per process, so its limit is the extra
 * time a person could notice.
 */
const ratio = (stage, label) =>
	Number((editor[label][stage]['ahead'].wallMs.median / editor[label][stage]['today'].wallMs.median).toFixed(3))
const thresholds = {
	...Object.fromEntries(
		['Market', 'Wide100'].flatMap((label) =>
			['completionsAfterEdit', 'errorsAfterEdit'].map((stage) => [
				`${stage}, ${label}, ahead / today`,
				{ value: ratio(stage, label), atMost: 0.6 },
			]),
		),
	),
	...(firstCall['today']
		? {
				'load and first call, ahead - today native, ms': {
					value: Number((firstCall['ahead'].wallMs.median - firstCall['today'].wallMs.median).toFixed(3)),
					atMost: 50,
				},
			}
		: {}),
}
const passes = Object.values(thresholds).every(({ value, atMost }) => value <= atMost)
const report = {
	environment: { ...environment, loadAverageAfter: os.loadavg().map((load) => Number(load.toFixed(2))) },
	parityChecks,
	thresholds,
	verdict: !onTarget
		? 'none: this host is not macOS x64'
		: !firstCall['today']
			? 'incomplete: pass --today'
			: passes
				? 'thresholds met on this host'
				: 'thresholds missed on this host',
	editor,
	firstCall,
	codegen,
}
if (options.out) writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`)

const cell = ({ wallMs, cpuMs }) => `${wallMs.median} [${wallMs.p10}-${wallMs.p90}] cpu ${cpuMs.median}`
const table = (title, rows) => {
	console.log(`\n${title}: median wall ms [p10-p90], median CPU ms`)
	for (const [label, variants] of rows) {
		console.log(`  ${label}`)
		for (const [name, result] of Object.entries(variants)) console.log(`    ${name.padEnd(14)} ${cell(result)}`)
	}
}
console.log(JSON.stringify(report.environment, null, 2))
console.log(`parity checks passed: ${parityChecks}`)
table(
	'Completions after an edit',
	Object.entries(editor).map(([label, result]) => [label, result.completionsAfterEdit]),
)
table(
	'Errors after an edit',
	Object.entries(editor).map(([label, result]) => [label, result.errorsAfterEdit]),
)
console.log('\nChecker work (deterministic): type instantiations')
for (const [label, { checkerWork }] of Object.entries(editor)) {
	console.log(
		`  ${label.padEnd(10)} ${Object.entries(checkerWork)
			.map(([name, work]) => `${name} ${work.instantiations}`)
			.join(', ')}`,
	)
}
table('Load and first call in a fresh process', [['Market mjs', firstCall]])
table('Warm code generation', Object.entries(codegen))
console.log(`\nthresholds: ${JSON.stringify(thresholds)}\nverdict: ${report.verdict}`)
