#!/usr/bin/env node
/**
 * The CI job that a user waits for: check the repository out, restore the `.tevm` cache of the last run,
 * and import every contract. Uses the production bundler and solc; only the injected cache differs.
 *
 *   SOLGRAPH_CORPUS=<dir with node_modules/@openzeppelin/contracts> node bench/ci.mjs [entries] [rounds] [step]
 *
 * Every job runs in its own process. Variants are interleaved. All variants must return identical modules.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDigestCache } from '../src/digestCache.mjs'
import { openGraph } from '../src/index.mjs'
import { discard, PRAGMA, tempDir, write } from '../test/project.mjs'
import { loadHead, median } from './head.mjs'

const VARIANTS = /** @type {const} */ (['head', 'head-content', 'digest-js', 'digest-native'])

/** One CI job. Prints its own measurements as JSON. @param {string} variant @param {string} root */
const job = async (variant, root) => {
	const { bundler, createCache, defaultConfig, solc } = await loadHead()
	const start = performance.now()
	const fao = {
		...fs,
		readFile: (/** @type {string} */ p, /** @type {BufferEncoding} */ e) => fsp.readFile(p, { encoding: e }),
		writeFile: fsp.writeFile,
		exists: async (/** @type {string} */ p) => fs.existsSync(p),
		stat: fsp.stat,
		mkdir: fsp.mkdir,
		rename: fsp.rename,
	}
	// The best fix inside today's cache: ignore the mtime and rely on the content hash it already stores.
	if (variant === 'head-content')
		fao.statSync = /** @type {any} */ ((/** @type {string} */ p) => ({ mtimeMs: 0, size: fs.statSync(p).size }))
	const inner = createCache('.tevm', /** @type {any} */ (fao), root)
	const cache = variant.startsWith('digest')
		? createDigestCache({
				graph: openGraph({ root, engine: variant === 'digest-js' ? 'js' : 'native' }),
				dir: path.join(root, '.tevm'),
				inner,
			})
		: inner
	let compiles = 0
	const counted = Object.assign(Object.create(solc), {
		version: solc.version,
		compile: (/** @type {any[]} */ ...args) => {
			compiles++
			return solc.compile(...args)
		},
	})
	const logger = { error: console.error, warn() {}, info() {}, log() {} }
	const bundle = bundler(
		defaultConfig,
		logger,
		/** @type {any} */ (fao),
		counted,
		/** @type {any} */ (cache),
		'@tevm/contract',
	)
	const output = createHash('sha256')
	for (const name of fs.readdirSync(path.join(root, 'contracts')).sort()) {
		const { code, modules } = bundle.resolveEsmModuleSync(path.join(root, 'contracts', name), root, false, false)
		// Each variant has its own project directory. That path is the only difference allowed between outputs.
		output.update(
			JSON.stringify([name, code, Object.entries(modules).sort(([a], [b]) => (a < b ? -1 : 1))]).replaceAll(root, ''),
		)
	}
	const cpu = process.cpuUsage()
	console.log(
		JSON.stringify({
			ms: performance.now() - start,
			cpu: (cpu.user + cpu.system) / 1000,
			compiles,
			output: output.digest('hex'),
		}),
	)
}

// biome-ignore format: a table
const PARENTS = ['token/ERC20/extensions/ERC20Permit', 'token/ERC20/extensions/ERC20Votes', 'token/ERC721/extensions/ERC721Enumerable', 'token/ERC1155/extensions/ERC1155Supply', 'governance/Governor', 'access/AccessControl', 'access/Ownable', 'utils/Pausable']

/** @param {string} root @param {string} corpus @param {number} count */
const project = (root, corpus, count) => {
	fs.cpSync(
		path.join(corpus, 'node_modules/@openzeppelin/contracts'),
		path.join(root, 'node_modules/@openzeppelin/contracts'),
		{ recursive: true, filter: (p) => !p.endsWith('.json') },
	)
	/** @type {Record<string, string>} */
	const files = { 'lib/Fees.sol': `${PRAGMA}library Fees { uint256 internal constant BASE = 10_000; }\n` }
	for (let i = 0; i < count; i++) {
		const parent = /** @type {string} */ (PARENTS[i % PARENTS.length])
		const name = path.basename(parent)
		const fees = i % 4 === 0 ? 'import {Fees} from "../lib/Fees.sol";\n' : ''
		files[`contracts/C${String(i).padStart(3, '0')}.sol`] =
			`${PRAGMA}import {${name}} from "@openzeppelin/contracts/${parent}.sol";\n${fees}abstract contract C${i} is ${name} { event E${i}(uint256 indexed id); }\n`
	}
	return write(root, files)
}

/** What `git checkout` does to a restored working tree: every file is written again. @param {string} root */
const checkout = (root) => {
	for (const name of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
		const file = path.join(root, name)
		if (name.endsWith('.sol') && !name.startsWith('.tevm') && fs.statSync(file).isFile())
			fs.writeFileSync(file, fs.readFileSync(file))
	}
}

const main = () => {
	const corpus = process.env['SOLGRAPH_CORPUS']
	if (!corpus) throw new Error('set SOLGRAPH_CORPUS')
	const count = Number(process.argv[2] ?? 40)
	const rounds = Number(process.argv[3] ?? 5)
	// With a step, the caches are filled once and only that step is repeated.
	const only = process.argv[4]
	/** Changes one file, then checks everything out again. */
	const change = (/** @type {string} */ root, /** @type {string} */ name, /** @type {number} */ round) => {
		const file = path.join(root, name)
		fs.writeFileSync(file, `${fs.readFileSync(file, 'utf8').replace(/\/\/ round \d+\n/, '')}// round ${round}\n`)
		checkout(root)
	}
	/** @type {[string, (root: string, round: number) => void][]} */
	const steps = [
		['no cache', (root) => discard(path.join(root, '.tevm'))],
		['same checkout', () => {}],
		['fresh checkout', checkout],
		['fresh checkout, 1 contract changed', (root, round) => change(root, 'contracts/C001.sol', round)],
		['fresh checkout, shared library changed', (root, round) => change(root, 'lib/Fees.sol', round)],
	]
	const roots = VARIANTS.map((variant) => [variant, project(tempDir(`solgraph-ci-${variant}-`), corpus, count)])
	/** @type {Map<string, { ms: number, cpu: number, compiles: number }[]>} */
	const results = new Map()
	for (let round = 0; round < rounds; round++) {
		for (const [step, prepare] of steps) {
			if (only && step !== only && !(round === 0 && step === 'no cache')) continue
			/** @type {Set<string>} */
			const outputs = new Set()
			const shift = round % roots.length
			for (const [variant, root] of [...roots.slice(shift), ...roots.slice(0, shift)]) {
				prepare(/** @type {string} */ (root), round)
				const started = performance.now()
				const run = spawnSync(
					process.execPath,
					[fileURLToPath(import.meta.url), '--job', /** @type {string} */ (variant), /** @type {string} */ (root)],
					{ encoding: 'utf8' },
				)
				const wall = performance.now() - started
				if (run.status !== 0) throw new Error(run.stderr)
				const { output, ...sample } = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '')
				outputs.add(output)
				results.set(`${step}|${variant}`, [...(results.get(`${step}|${variant}`) ?? []), { ...sample, ms: wall }])
			}
			if (outputs.size !== 1) throw new Error(`variants disagree after "${step}"`)
		}
	}
	console.log(
		`${count} contracts, ${rounds} rounds, identical output in every step. Median wall time of a whole job in ms (min to max), CPU ms, solc runs\n`,
	)
	console.log(`| step | ${VARIANTS.join(' | ')} |\n|---|${VARIANTS.map(() => '---:|').join('')}`)
	for (const [step] of steps) {
		if (!results.has(`${step}|head`)) continue
		const cells = VARIANTS.map((variant) => {
			const samples = results.get(`${step}|${variant}`) ?? []
			const ms = samples.map((s) => s.ms)
			return `${median(ms).toFixed(0)} (${Math.min(...ms).toFixed(0)} to ${Math.max(...ms).toFixed(0)}), ${median(samples.map((s) => s.cpu)).toFixed(0)}, ${median(samples.map((s) => s.compiles))}`
		})
		console.log(`| ${step} | ${cells.join(' | ')} |`)
	}
	console.log('\n| cache | MB on disk | MB as .tar.gz |\n|---|---:|---:|')
	for (const [variant, root] of roots) {
		const files = fs.readdirSync(path.join(/** @type {string} */ (root), '.tevm'), {
			recursive: true,
			encoding: 'utf8',
		})
		const bytes = files.reduce(
			(sum, name) => sum + fs.statSync(path.join(/** @type {string} */ (root), '.tevm', name)).size,
			0,
		)
		const archive = spawnSync('sh', ['-c', 'tar czf - .tevm | wc -c'], { cwd: root, encoding: 'utf8' })
		console.log(`| ${variant} | ${(bytes / 1e6).toFixed(1)} | ${(Number(archive.stdout) / 1e6).toFixed(2)} |`)
	}
}

if (process.argv[2] === '--job')
	await job(/** @type {string} */ (process.argv[3]), /** @type {string} */ (process.argv[4]))
else main()
