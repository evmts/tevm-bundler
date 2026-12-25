/**
 * Interleaved comparison of the three designs, one process per cell.
 *
 *   node bench/bench.mjs [rounds] [edits]
 *
 * Optional: SOLAR_SOLJSON adds the Solar arm, SOLAR_BIN a native `solar`, and RUNTIME_RS_NODE (a
 * built `tevm_runtime_rs.*.node`) the code generation of today's native addon. Numbers describe the machine they ran on and no other platform.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, cpus, loadavg, platform, release } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emitModule } from '../src/emit.mjs'
import { createSession } from '../src/index.mjs'
import { emit } from './reference.mjs'
import { depsDir } from './repo-hooks.mjs'

const rounds = Number(process.argv[2] ?? 5)
const edits = Number(process.argv[3] ?? 10)
const contracts = join(depsDir, 'node_modules/@openzeppelin/contracts')
const cell = fileURLToPath(new URL('cell.mjs', import.meta.url))
const arms = ['solc', ...(process.env.SOLAR_SOLJSON ? ['solar'] : []), 'interfaces']

/**
 * Runs a cell under a small shell. Started directly, it would report this process's peak memory as
 * its own, because a child inherits the high-water mark of the process that spawned it.
 * @param {string[]} args
 */
const measure = (args) =>
	JSON.parse(
		execFileSync('/bin/sh', ['-c', '"$@"; exit $?', 'sh', process.execPath, ...args], {
			encoding: 'utf8',
			maxBuffer: 1 << 26,
		}),
	)

/** @param {number[]} values @param {number} q */
const quantile = (values, q) =>
	[...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))] ?? Number.NaN
/** Median and range. @param {number[]} values */
const show = (values, digits = 1) =>
	`${quantile(values, 0.5).toFixed(digits)} (${Math.min(...values).toFixed(digits)}–${Math.max(...values).toFixed(digits)})`
/** @param {string[][]} rows */
const table = (rows) => {
	const [head = [], ...body] = rows
	console.log([head, head.map(() => '---'), ...body].map((row) => `| ${row.join(' | ')} |`).join('\n'), '\n')
}

console.log(
	`${platform()} ${release()} ${arch()}, ${cpus()[0]?.model} × ${cpus().length}, node ${process.version}, load ${loadavg().map((x) => x.toFixed(1))}`,
)
console.log(`${rounds} interleaved rounds, ${edits} edits each. Median (min–max), milliseconds unless noted.\n`)

for (const [label, target, project] of [
	['ERC20 (5 files)', 'token/ERC20/ERC20.sol', undefined],
	['Governor (29 files)', 'governance/Governor.sol', undefined],
	['all of OpenZeppelin 5.6.1', 'token/ERC20/ERC20.sol', contracts],
]) {
	/** @type {Record<string, any[]>} */
	const results = Object.fromEntries(arms.map((arm) => [arm, []]))
	for (let round = 0; round < rounds; round++) {
		for (let i = 0; i < arms.length; i++) {
			const arm = /** @type {string} */ (arms[(i + round) % arms.length])
			const args = [
				cell,
				arm,
				join(contracts, /** @type {string} */ (target)),
				String(project ? 0 : edits),
				...(project ? [project] : []),
			]
			results[arm]?.push(measure(args))
		}
	}
	console.log(`### ${label}\n`)
	const columns = project
		? ['design', 'compiler load', 'every module', 'modules', 'CPU', 'peak RSS (MB)']
		: ['design', 'compiler load', 'first module', 'after an edit', 'p90 edit', 'CPU', 'peak RSS (MB)']
	table([
		columns,
		...arms.map((arm) => {
			const runs = results[arm] ?? []
			const pick = (/** @type {string} */ key) => runs.map((run) => run[key])
			const middle = project
				? [show(pick('all'), 0), String(runs[0]?.modules)]
				: [
						show(pick('first')),
						show(runs.flatMap((run) => run.edited)),
						quantile(
							runs.flatMap((run) => run.edited),
							0.9,
						).toFixed(1),
					]
			return [arm, show(pick('load')), ...middle, show(pick('cpu'), 0), show(pick('rss'), 0)]
		}),
	])
}

// What today's platform package accelerates: code generation from finished artifacts.
const native = process.env.RUNTIME_RS_NODE && createRequire(import.meta.url)(process.env.RUNTIME_RS_NODE)
console.log('### Code generation alone, `.d.ts`\n')
const rows = [['contract', '`@tevm/runtime` (JS)', ...(native ? ['`runtime-rs` (native)'] : []), 'this experiment']]
for (const target of ['token/ERC20/ERC20.sol', 'governance/Governor.sol']) {
	const { artifacts = [] } = createSession().analyze(join(contracts, target))
	const byName = Object.fromEntries(artifacts.map((artifact) => [artifact.contractName, artifact]))
	const json = JSON.stringify(byName)
	/** @type {[string, () => unknown][]} */
	const generators = [
		['js', () => emit(byName, 'dts')],
		...(native
			? /** @type {[string, () => unknown][]} */ ([
					['native', () => native.generateRuntimeJs(json, 'dts', false, 'tevm/contract')],
				])
			: []),
		['ours', () => emitModule(artifacts, 'dts', 'tevm/contract')],
	]
	/** @type {Record<string, number[]>} */
	const samples = Object.fromEntries(generators.map(([name]) => [name, []]))
	for (let i = 0; i < 1200; i++) {
		for (const [name, run] of generators) {
			const start = performance.now()
			run()
			if (i >= 200) samples[name]?.push(performance.now() - start)
		}
	}
	rows.push([target, ...generators.map(([name]) => show(samples[name] ?? [], 3))])
}
table(rows)

// Whole processes, node start-up included.
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const governor = join(contracts, 'governance/Governor.sol')
const wall = (/** @type {string[]} */ args, command = process.execPath, input = '') =>
	Array.from({ length: Math.max(rounds, 5) }, () => {
		const start = performance.now()
		const { status, stderr } = spawnSync(command, args, { input, maxBuffer: 1 << 28 })
		if (status !== 0) throw new Error(String(stderr))
		return performance.now() - start
	})
console.log('### Whole process for Governor, node start-up included\n')
const commands = [
	['command', 'wall time'],
	['`node -e 0`', show(wall(['-e', '0']), 0)],
	['`cli.mjs Governor.sol`', show(wall([cli, governor]), 0)],
	[
		"`require('solc')` and nothing else",
		show(wall(['-e', `require(${JSON.stringify(join(depsDir, 'node_modules/solc'))})`]), 0),
	],
]
if (process.env.SOLAR_BIN) {
	// The ceiling for a native addon: a full Solidity front end as machine code, given its input ready-made.
	const session = createSession()
	const sources = Object.entries(session.sources(session.analyze(governor).files)).map(([path, { code }]) => [
		path,
		{ content: code },
	])
	const settings = { outputSelection: { [governor]: { '*': ['abi', 'userdoc'] } } }
	const input = JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(sources), settings })
	commands.push(['native `solar --standard-json`', show(wall(['--standard-json'], process.env.SOLAR_BIN, input), 0)])
}
table(commands)
const size = (/** @type {string} */ path) => `${(readFileSync(path).length / 1e6).toFixed(2)} MB`
console.log(`soljson.js of solc-js: ${size(join(depsDir, 'node_modules/solc/soljson.js'))}`)
if (process.env.SOLAR_SOLJSON) console.log(`soljson.js of Solar: ${size(process.env.SOLAR_SOLJSON)}`)
