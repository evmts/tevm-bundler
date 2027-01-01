/**
 * Cold start and edit latency of three ways to import Solidity, on identical input.
 *
 *   node bench/build-best.mjs <repo> <best.mjs>
 *   node bench/bench.mjs --repo <built checkout> --best <best.mjs> [--native <solc>] [--rounds 15] [--edits 5]
 *                        [--input DAO] [--work <directory>] [--out result.json]
 *
 * Every sample is a new process. Rounds are interleaved in rotating order. A variant whose module text differs by one
 * byte from the others stops the run. See nodes.mjs for choosing the Node executables on Windows on ARM.
 *
 *   today             @tevm/unplugin as built from the repository, no disk cache
 *   today, cached     the same with its .tevm cache filled
 *   best              the same pipeline bundled into one file, solc started only when needed, no disk cache
 *   best, cached      ... with the cache filled
 *   best, native      ... with a native solc process instead of WebAssembly, no disk cache
 *   candidate         this experiment, no confirmation on record; `confirmed` is when solc has agreed
 *   candidate, cached the same with confirmations on record
 */
import { spawnSync } from 'node:child_process'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { cpus, release, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodes } from './nodes.mjs'

/** @type {Record<string, string>} */
const options = {}
for (let i = 2; i < process.argv.length; i += 2)
	options[/** @type {string} */ (process.argv[i]).slice(2)] = /** @type {string} */ (process.argv[i + 1])
const { rounds = '15', edits = '5', work = tmpdir(), out } = options
const need = (/** @type {string} */ name) =>
	path.resolve(
		options[name] ??
			(() => {
				throw new Error(`--${name} is required`)
			})(),
	)
const repo = need('repo')
const best = need('best')
const native = options['native'] && path.resolve(options['native'])

const here = fileURLToPath(new URL('.', import.meta.url))
const workload = path.join(here, 'workload.mjs')
const packages = path.join(here, '..', 'node_modules')

/** What an application developer writes, and edits, on top of a large library. */
const DAO = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Governor} from "@openzeppelin/contracts/governance/Governor.sol";
import {GovernorCountingSimple} from "@openzeppelin/contracts/governance/extensions/GovernorCountingSimple.sol";
import {GovernorVotes, IVotes} from "@openzeppelin/contracts/governance/extensions/GovernorVotes.sol";
/// @notice Decides by simple majority
contract Dao is Governor, GovernorCountingSimple, GovernorVotes {
	constructor(IVotes token) Governor("Dao") GovernorVotes(token) {}
	function votingDelay() public pure override returns (uint256) { return 1 days; }
	function votingPeriod() public pure override returns (uint256) { return 1 weeks; }
	function quorum(uint256) public pure override returns (uint256) { return 4e18; }
}
`

/** A project of its own for each variant, so that caches cannot leak between them. */
const project = () => {
	const dir = mkdtempSync(path.join(work, 'bench-'))
	cpSync(path.join(here, '..', 'demo', 'contracts'), path.join(dir, 'contracts'), { recursive: true })
	writeFileSync(path.join(dir, 'contracts', 'Dao.sol'), DAO)
	mkdirSync(path.join(dir, 'node_modules'))
	// The package is shared by all projects and only read. Edits go to the project's own contracts, because a write to a
	// shared file would invalidate every other project's cache. A junction needs no privileges on Windows, and every variant keeps the project's own path as the module id.
	symlinkSync(
		realpathSync(path.join(packages, '@openzeppelin')),
		path.join(dir, 'node_modules', '@openzeppelin'),
		'junction',
	)
	const contract = path.join(dir, 'node_modules', '@tevm', 'contract')
	mkdirSync(contract, { recursive: true })
	writeFileSync(path.join(contract, 'package.json'), '{"name":"@tevm/contract","main":"index.js"}')
	writeFileSync(path.join(contract, 'index.js'), '')
	writeFileSync(path.join(dir, 'package.json'), '{"private":true,"type":"module"}')
	writeFileSync(path.join(dir, 'tsconfig.json'), '{"compilerOptions":{"plugins":[{"name":"@tevm/ts-plugin"}]}}')
	return dir
}
const OZ = 'node_modules/@openzeppelin/contracts'
const inputs = {
	'one small contract': ['contracts/Counter.sol'],
	'a DAO on OpenZeppelin': ['contracts/Dao.sol'],
	'eight contracts': [
		'contracts/Counter.sol',
		...[
			'token/ERC20/extensions/ERC20Votes',
			'token/ERC721/extensions/ERC721Enumerable',
			'token/ERC1155/ERC1155',
			'access/AccessControl',
			'governance/TimelockController',
			'proxy/ERC1967/ERC1967Proxy',
			'utils/cryptography/MessageHashUtils',
		].map((f) => `${OZ}/${f}.sol`),
	],
}
const variants = [
	{ name: 'today', variant: 'today', cached: false },
	{ name: 'today, cached', variant: 'today', cached: true },
	{ name: 'best', variant: 'best', cached: false },
	{ name: 'best, cached', variant: 'best', cached: true },
	...(native ? [{ name: 'best, native', variant: 'best-native', cached: false }] : []),
	{ name: 'candidate', variant: 'candidate', cached: false },
	{ name: 'candidate, cached', variant: 'candidate', cached: true },
]

const quantile = (/** @type {number[]} */ xs, /** @type {number} */ q) => {
	const s = xs.toSorted((a, b) => a - b)
	const at = (s.length - 1) * q
	const low = s[Math.floor(at)] ?? Number.NaN
	const high = s[Math.ceil(at)] ?? low
	return low + (high - low) * (at % 1)
}
const spread = (/** @type {number[]} */ xs) =>
	`${quantile(xs, 0.5).toFixed(0)} (${quantile(xs, 0.25).toFixed(0)}-${quantile(xs, 0.75).toFixed(0)})`

const report = {
	host: `${process.platform} ${release()}`,
	cpu: cpus()[0]?.model,
	rounds: Number(rounds),
	nodes: /** @type {any} */ ({}),
}
for (const { label, command } of nodes()) {
	const [exe = '', ...prefix] = command
	let retired = 0
	const results = (report.nodes[label] = /** @type {any} */ ({}))
	for (const [input, files] of Object.entries(inputs)) {
		if (options['input'] && !input.includes(options['input'])) continue
		const setups = variants.map((v) => ({ ...v, dir: project(), filled: false, samples: /** @type {any[]} */ ([]) }))
		let sha = ''
		const run = (/** @type {(typeof setups)[number]} */ setup) => {
			const { dir } = setup
			const cache = path.join(dir, '.tevm')
			if (!setup.cached && existsSync(cache)) renameSync(cache, path.join(dir, `.retired-${retired++}`))
			const job = JSON.stringify({
				variant: setup.variant,
				files: files.map((f) => path.join(dir, f).replaceAll('\\', '/')),
				repo,
				best,
				native,
				edits: setup.cached ? 0 : Number(edits),
			})
			const p = spawnSync(exe, [...prefix, workload, job], { cwd: dir, encoding: 'utf8' })
			if (p.status !== 0)
				throw new Error(`${setup.name}: ${p.stderr.match(/^\w*Error.*$/m)?.[0] ?? p.stderr.slice(-500)}`)
			const sample = JSON.parse(p.stdout)
			sha ||= sample.sha
			if (sample.sha !== sha) throw new Error(`${setup.name} produced different module text for ${input}`)
			// Guards the comparison itself. The original imports solc even when its cache answers, so only `best` can tell.
			if (setup.name === 'best, cached' && setup.filled && sample.compiler)
				throw new Error(`${input}: the cache was not used`)
			setup.filled = true
			return sample
		}
		for (const setup of setups) if (setup.cached) run(setup)
		for (let round = -1; round < Number(rounds); round++) {
			for (let i = 0; i < setups.length; i++) {
				const setup = /** @type {(typeof setups)[number]} */ (setups[(i + round + 1) % setups.length])
				const sample = run(setup)
				if (round >= 0) setup.samples.push(sample)
			}
		}
		console.log(`\n${label} Node, ${input}: milliseconds from process start, median (quartiles) of ${rounds}`)
		console.table(
			Object.fromEntries(
				setups.map(({ name, samples }) => [
					name,
					{
						'module ready': spread(samples.map((s) => s.ready)),
						confirmed: name.startsWith('candidate') ? spread(samples.map((s) => s.done)) : '',
						'after an edit':
							samples[0].saves.length > 0
								? quantile(
										samples.flatMap((s) => s.saves.slice(1)),
										0.5,
									).toFixed(1)
								: '',
						'memory MB': (
							quantile(
								samples.map((s) => s.rss),
								0.5,
							) / 1e6
						).toFixed(0),
					},
				]),
			),
		)
		results[input] = Object.fromEntries(
			setups.map(({ name, samples }) => [
				name,
				samples.map(({ ready, done, rss, saves }) => ({ ready, done, rss, saves })),
			]),
		)
	}
}
if (out) writeFileSync(out, JSON.stringify(report))
