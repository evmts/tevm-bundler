#!/usr/bin/env node
/**
 * Warm/cold interleaved benchmark suite with a zero-tolerance parity gate.
 *
 * Each benchmark has two or more variants that must produce byte-identical output
 * (cold cache vs warm cache, sync vs async, remappings in either declaration order).
 * The gate runs first. One differing byte exits 1 and no timing is reported.
 *
 * Timing: every round runs each variant once in a freshly shuffled order, so drift in
 * machine load hits all variants alike. Warm-up rounds are discarded. A sample is the
 * wall time of one batch divided by its operation count. The report gives min, median,
 * p95, p99, and IQR per variant.
 *
 *   pnpm build && node bench/run.mjs
 *   BENCH_ROUNDS=60 BENCH_WARMUP=5 node bench/run.mjs --out bench/results/latest.json
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bundler } from '../packages/base-bundler/src/index.js'
import { getArtifactsPath } from '../packages/bundler-cache/src/getArtifactsPath.js'
import { getMetadataPath } from '../packages/bundler-cache/src/getMetadataPath.js'
import { createCache } from '../packages/bundler-cache/src/index.js'
import { defaultConfig } from '../packages/config/src/index.js'
import { moduleFactory } from '../packages/resolutions/src/moduleFactory.js'
import { resolveImportPath } from '../packages/resolutions/src/utils/resolveImportPath.js'
import { scanSolidityImports } from '../packages/resolutions/src/utils/scanSolidityImports.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROUNDS = Math.max(5, Number(process.env['BENCH_ROUNDS'] ?? 30))
const WARMUP = Math.max(1, Number(process.env['BENCH_WARMUP'] ?? 3))
const SEED = Number(process.env['BENCH_SEED'] ?? 0xbe7c4a11) >>> 0
const outIndex = process.argv.indexOf('--out')
const outPath = outIndex === -1 ? undefined : process.argv[outIndex + 1]

const requireFrom = (packageName) => createRequire(path.join(here, '..', 'packages', packageName, 'package.json'))

/** Loads the same `effect/Effect` module instance that `@tevm/resolutions` imports. */
const loadEffect = async () => {
	const packageJsonPath = requireFrom('resolutions').resolve('effect/package.json')
	let entry = JSON.parse(readFileSync(packageJsonPath, 'utf8')).exports['./Effect']
	while (typeof entry !== 'string') entry = entry.import ?? entry.default
	return import(pathToFileURL(path.join(path.dirname(packageJsonPath), entry)).href)
}
const { runPromise, runSync } = await loadEffect()
const solc = requireFrom('base-bundler')('solc')

const makeRng = (seed) => {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}
const random = makeRng(SEED)
const shuffled = (items) => {
	const copy = [...items]
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1))
		;[copy[i], copy[j]] = [copy[j], copy[i]]
	}
	return copy
}

const fao = {
	existsSync,
	exists: async (filePath) => existsSync(filePath),
	readFile: (filePath, encoding) => readFile(filePath, { encoding }),
	readFileSync,
	writeFileSync,
	writeFile,
	statSync,
	stat,
	mkdirSync,
	mkdir,
	rename,
	renameSync,
}
const silentLogger = { error: () => {}, warn: () => {}, info: () => {}, log: () => {} }

// ---------------------------------------------------------------- fixtures

const tempDir = mkdtempSync(path.join(tmpdir(), 'tevm-bench-parity-'))
const contractsDir = path.join(tempDir, 'contracts')
mkdirSync(contractsDir, { recursive: true })
const entryPath = path.join(contractsDir, 'Vault.sol')
writeFileSync(
	path.join(contractsDir, 'Math.sol'),
	'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nlibrary Math { function add(uint256 a, uint256 b) internal pure returns (uint256) { return a + b; } }\n',
)
writeFileSync(
	path.join(contractsDir, 'Owned.sol'),
	'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Owned { address public owner; constructor() { owner = msg.sender; } }\n',
)
writeFileSync(
	entryPath,
	'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\nimport {Math} from "./Math.sol";\nimport "./Owned.sol";\ncontract Vault is Owned {\n\tuint256 public total;\n\tevent Deposited(address indexed from, uint256 amount);\n\tfunction deposit(uint256 amount) external { total = Math.add(total, amount); emit Deposited(msg.sender, amount); }\n}\n',
)

let coldCounter = 0
const newBundler = (cacheDir) =>
	bundler(defaultConfig, silentLogger, fao, solc, createCache(cacheDir, fao, tempDir), '@tevm/contract')
const coldBundler = () => newBundler(`.tevm-cold-${coldCounter++}`)
const warmBundler = newBundler('.tevm-warm')

const GRAPH_SIZE = 64
const graphFile = (index) => `/graph/M${index}.sol`
const graphSources = new Map(
	Array.from({ length: GRAPH_SIZE }, (_, index) => {
		// A ring with chords: every module imports its two successors and one far module, so the graph is cyclic.
		const imports = [index + 1, index + 2, index * 7 + 3].map((dep) => dep % GRAPH_SIZE)
		const source = `pragma solidity ^0.8.20;\n${imports.map((dep) => `import "./M${dep}.sol";\n`).join('')}contract M${index} {}\n`
		return [graphFile(index), source]
	}),
)
const graphRead = (filePath) => {
	const source = graphSources.get(filePath)
	if (source === undefined) throw new Error(`ENOENT ${filePath}`)
	return source
}
const graphFao = {
	readFileSync: graphRead,
	readFile: async (filePath) => graphRead(filePath),
	existsSync: (filePath) => graphSources.has(filePath),
	exists: async (filePath) => graphSources.has(filePath),
}
const runGraph = (sync) => moduleFactory(graphFile(0), graphRead(graphFile(0)), {}, [], graphFao, sync)
const serializeGraph = (modules) => JSON.stringify(Array.from(modules.entries()))

const remappingEntries = Array.from({ length: 24 }, (_, index) => [
	`@scope${index}/${'pkg/'.repeat(index % 4)}`,
	`/project/node_modules/@scope${index}/${'pkg/'.repeat(index % 4)}src/`,
])
remappingEntries.push(['@scope7/', '/project/vendor/scope7/'], ['@scope7/pkg/pkg/pkg/deep/', '/project/vendor/deep/'])
const remappingsForward = Object.fromEntries(remappingEntries)
const remappingsReversed = Object.fromEntries([...remappingEntries].reverse())
const remapImports = remappingEntries.flatMap(([key]) => [
	`${key}Token.sol`,
	`${key}a/../b/Token.sol`,
	`${key}deep/x/Y.sol`,
])
const resolveAll = (remappings) =>
	remapImports.map((importPath) =>
		runSync(resolveImportPath('/project/src/Main.sol', importPath, remappings, [], true)),
	)

const scanSource = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${Array.from(
	{ length: 200 },
	(_, index) =>
		`/* import "./Commented${index}.sol"; */\nimport {C${index}} from "./lib/C${index}.sol"; // import "./Trailing${index}.sol";\nstring constant S${index} = "import './InString${index}.sol';";\n`,
).join('')}contract Big {}\n`

const cachePathIds = Array.from({ length: 256 }, (_, index) =>
	index % 4 === 0
		? `/outside/lib${index}/Token${index}.sol`
		: index % 4 === 1
			? `../sibling${index}/Token${index}.sol`
			: index % 4 === 2
				? `${tempDir}/__external__/Token${index}.sol`
				: `${tempDir}/contracts/deep/${index}/Token${index}.sol`,
)

// ---------------------------------------------------------------- benchmarks

/**
 * @typedef {{ name: string, ops: number, run: () => unknown | Promise<unknown> }} Variant
 * @typedef {{ name: string, parity: string, variants: Variant[], equal?: (outputs: unknown[]) => string | undefined }} Benchmark
 */

/** @type {Benchmark[]} */
const benchmarks = [
	{
		name: 'resolveEsmModule (solc, 3 files)',
		parity: 'cold cache = warm cache = sync warm cache, byte-identical module code',
		variants: [
			{
				name: 'cold cache (async)',
				ops: 1,
				run: async () => (await coldBundler().resolveEsmModule(entryPath, tempDir, false, true)).code,
			},
			{
				name: 'warm cache (async)',
				ops: 1,
				run: async () => (await warmBundler.resolveEsmModule(entryPath, tempDir, false, true)).code,
			},
			{
				name: 'warm cache (sync)',
				ops: 1,
				run: () => warmBundler.resolveEsmModuleSync(entryPath, tempDir, false, true).code,
			},
		],
	},
	{
		name: 'resolveDts (solc, 3 files)',
		parity: 'cold cache = warm cache = sync warm cache, byte-identical declarations',
		variants: [
			{
				name: 'cold cache (sync)',
				ops: 1,
				run: () => coldBundler().resolveDtsSync(entryPath, tempDir, false, false).code,
			},
			{
				name: 'warm cache (sync)',
				ops: 1,
				run: () => warmBundler.resolveDtsSync(entryPath, tempDir, false, false).code,
			},
			{
				name: 'warm cache (async)',
				ops: 1,
				run: async () => (await warmBundler.resolveDts(entryPath, tempDir, false, false)).code,
			},
		],
	},
	{
		name: `moduleFactory (${GRAPH_SIZE}-module cyclic graph)`,
		parity: 'sync = async, identical module map in identical key order',
		variants: [
			{ name: 'sync', ops: 1, run: () => serializeGraph(runSync(runGraph(true))) },
			{ name: 'async', ops: 1, run: async () => serializeGraph(await runPromise(runGraph(false))) },
		],
	},
	{
		name: `resolveImportPath (${remapImports.length} imports, ${remappingEntries.length} remappings)`,
		parity: 'declaration order = reversed declaration order, identical resolved paths',
		variants: [
			{ name: 'declared order', ops: remapImports.length, run: () => resolveAll(remappingsForward).join('\n') },
			{ name: 'reversed order', ops: remapImports.length, run: () => resolveAll(remappingsReversed).join('\n') },
		],
	},
	{
		name: `scanSolidityImports (${scanSource.length} chars)`,
		parity: 'repeat scans identical; exactly the 200 real imports found',
		variants: [
			{ name: 'first pass', ops: 1, run: () => JSON.stringify(scanSolidityImports(scanSource)) },
			{ name: 'repeat pass', ops: 1, run: () => JSON.stringify(scanSolidityImports(scanSource)) },
		],
		equal: ([first]) => {
			const imports = JSON.parse(/** @type {string} */ (first))
			const ok =
				imports.length === 200 && imports.every(({ path: importPath }, index) => importPath === `./lib/C${index}.sol`)
			return ok ? undefined : `expected the 200 real imports, got ${imports.length}`
		},
	},
	{
		name: `cache path (${cachePathIds.length} module IDs)`,
		parity: 'getArtifactsPath dir = getMetadataPath dir; all dirs distinct and inside cacheRoot',
		variants: [
			{
				name: 'getArtifactsPath',
				ops: cachePathIds.length,
				run: () => cachePathIds.map((id) => getArtifactsPath(id, 'mjs', tempDir, '.tevm').dir).join('\n'),
			},
			{
				name: 'getMetadataPath',
				ops: cachePathIds.length,
				run: () => cachePathIds.map((id) => getMetadataPath(id, tempDir, '.tevm').dir).join('\n'),
			},
		],
		equal: ([first]) => {
			const dirs = /** @type {string} */ (first).split('\n')
			const root = `${path.join(tempDir, '.tevm')}${path.sep}`
			if (new Set(dirs).size !== dirs.length) return 'two module IDs share a cache directory'
			return dirs.every((dir) => dir.startsWith(root)) ? undefined : 'a cache directory is outside cacheRoot'
		},
	},
]

// ---------------------------------------------------------------- parity gate

let parityChecks = 0
const parityFailures = []
for (const benchmark of benchmarks) {
	// Two passes: the second pass sees every cache warm.
	for (let pass = 0; pass < 2; pass++) {
		const outputs = []
		for (const variant of benchmark.variants) outputs.push(await variant.run())
		for (let index = 1; index < outputs.length; index++) {
			parityChecks++
			if (outputs[index] !== outputs[0]) {
				parityFailures.push(
					`${benchmark.name}: "${benchmark.variants[index].name}" differs from "${benchmark.variants[0].name}"`,
				)
			}
		}
		if (benchmark.equal) {
			parityChecks++
			const failure = benchmark.equal(outputs)
			if (failure) parityFailures.push(`${benchmark.name}: ${failure}`)
		}
	}
}
if (parityFailures.length > 0) {
	for (const failure of parityFailures) console.error(`PARITY FAIL: ${failure}`)
	console.error(`parity gate: ${parityFailures.length} of ${parityChecks} checks failed; no timing reported`)
	rmSync(tempDir, { recursive: true, force: true })
	process.exit(1)
}
console.log(`parity gate: ${parityChecks}/${parityChecks} checks passed (tolerance 0)`)

// ---------------------------------------------------------------- timing

const quantile = (sorted, q) => {
	const position = (sorted.length - 1) * q
	const low = Math.floor(position)
	const high = Math.ceil(position)
	return sorted[low] + (sorted[high] - sorted[low]) * (position - low)
}
const summarize = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	return {
		samples: sorted.length,
		min: sorted[0],
		median: quantile(sorted, 0.5),
		p95: quantile(sorted, 0.95),
		p99: quantile(sorted, 0.99),
		iqr: quantile(sorted, 0.75) - quantile(sorted, 0.25),
		max: sorted[sorted.length - 1],
	}
}
const format = (microseconds) =>
	microseconds >= 1000 ? `${(microseconds / 1000).toFixed(2)} ms` : `${microseconds.toFixed(2)} µs`

const results = []
for (const benchmark of benchmarks) {
	/** @type {Map<string, number[]>} */
	const samples = new Map(benchmark.variants.map((variant) => [variant.name, []]))
	for (let round = 0; round < WARMUP + ROUNDS; round++) {
		for (const variant of shuffled(benchmark.variants)) {
			const start = process.hrtime.bigint()
			await variant.run()
			const elapsed = Number(process.hrtime.bigint() - start) / 1000 / variant.ops
			if (round >= WARMUP) samples.get(variant.name)?.push(elapsed)
		}
	}
	console.log(`\n${benchmark.name}\n  parity: ${benchmark.parity}`)
	console.log('  | variant | samples | min | median | p95 | p99 | IQR |')
	console.log('  | --- | ---: | ---: | ---: | ---: | ---: | ---: |')
	const variants = benchmark.variants.map((variant) => {
		const stats = summarize(/** @type {number[]} */ (samples.get(variant.name)))
		console.log(
			`  | ${variant.name} | ${stats.samples} | ${format(stats.min)} | ${format(stats.median)} | ${format(stats.p95)} | ${format(stats.p99)} | ${format(stats.iqr)} |`,
		)
		return { name: variant.name, unit: 'microseconds per operation', ...stats }
	})
	results.push({ name: benchmark.name, parity: benchmark.parity, variants })
}

rmSync(tempDir, { recursive: true, force: true })

if (outPath) {
	const report = {
		generatedAt: new Date().toISOString(),
		node: process.version,
		platform: `${process.platform} ${process.arch}`,
		cpu: `${cpus()[0]?.model ?? 'unknown'} x${cpus().length}`,
		rounds: ROUNDS,
		warmupRounds: WARMUP,
		seed: SEED,
		parity: { checks: parityChecks, failures: 0, tolerance: 0 },
		benchmarks: results,
	}
	mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
	writeFileSync(outPath, `${JSON.stringify(report, null, '\t')}\n`)
	console.log(`\nwrote ${outPath}`)
}
console.log(
	`\nbench: ${benchmarks.length} benchmarks, ${results.reduce((n, b) => n + b.variants.length, 0)} variants, ${ROUNDS} measured rounds each, parity failures 0`,
)
