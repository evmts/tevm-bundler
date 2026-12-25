#!/usr/bin/env node
/**
 * Time to know the import graph of a whole project, on identical input, for five designs:
 *
 *   head-ts      @tevm/resolutions, one moduleFactory call per entry (what every bundler plugin runs today)
 *   head-rs      @tevm/resolutions-rs, one moduleFactoryJs call per entry
 *   best-rs      stack-best/: the same crate behind a project-level, incremental, error-tolerant entry point
 *   js           src/reference.mjs: the new design in plain JavaScript
 *   native       native/solgraph.c
 *
 *   SOLGRAPH_CORPUS=<dir> STACK_BEST=<addon> node bench/graph.mjs [rounds] [project,...] [design,...]
 *
 * Each sample is a new process. Designs are interleaved. "cold" is the wall time of the whole process:
 * node starts, loads the design, and answers. "first" excludes node and module loading. "warm" is a
 * refresh without a change. "edit" is a refresh after one file changed, including the list of affected entries.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { openGraph } from '../src/index.mjs'
import { fixture, synthesize } from '../test/project.mjs'
import { loadCrate, loadResolver, median } from './head.mjs'

const DESIGNS = process.argv[4]?.split(',') ?? ['head-ts', 'head-rs', 'best-rs', 'js', 'native']

/** @typedef {{ name: string, root: string, entries: string[], files: string[], edit: string }} Project */

/** Returns a function that answers for the whole project and names the affected entries where it can. @param {string} design @param {Project} project */
const load = async (design, { root, entries, files }) => {
	if (design === 'js' || design === 'native') {
		const graph = openGraph({ root, entries, engine: design })
		return async () => graph.update().affected.length
	}
	if (design === 'head-ts') {
		const { moduleFactory, runSync } = await loadResolver()
		const fao = /** @type {any} */ ({ existsSync, readFileSync })
		return async () => {
			for (const file of files) {
				try {
					runSync(moduleFactory(file, readFileSync(file, 'utf8'), {}, [], fao, true))
				} catch {}
			}
			return -1
		}
	}
	if (design === 'head-rs') {
		const { crate, error } = loadCrate()
		if (!crate) throw error
		return async () => {
			for (const file of files) await crate.moduleFactoryJs(file, readFileSync(file, 'utf8')).catch(() => {})
			return -1
		}
	}
	const { Project } = createRequire(import.meta.url)(path.resolve(process.env['STACK_BEST'] ?? 'missing'))
	const project = new Project([], [])
	/** @type {Map<string, string>} */
	let known = new Map()
	return async () => {
		const result = await project.refresh(files)
		/** @type {Map<string, string[]>} */
		const importers = new Map()
		const next = new Map(result.files.map((/** @type {any} */ f) => [f.path, f.sha256]))
		for (const f of result.files) {
			for (const to of f.imports) {
				const known = importers.get(to)
				if (known) known.push(f.path)
				else importers.set(to, [f.path])
			}
		}
		const reached = new Set(
			result.files
				.filter((/** @type {any} */ f) => known.get(f.path) !== f.sha256)
				.map((/** @type {any} */ f) => f.path),
		)
		for (const file of reached) for (const from of importers.get(file) ?? []) reached.add(from)
		known = next
		return files.filter((file) => reached.has(file)).length
	}
}

/** @param {string} design @param {Project} project */
const sample = async (design, project) => {
	const answer = await load(design, project)
	const cpu = process.cpuUsage()
	const start = performance.now()
	const total = await answer()
	const first = performance.now() - start
	const used = process.cpuUsage(cpu)
	const spent = { first, cpu: (used.user + used.system) / 1000, rss: process.memoryUsage().rss / 1e6 }
	if (process.env['ONLY_FIRST']) return console.log(JSON.stringify(spent))
	// A design that needs seconds is asked once per step, so that a run ends in reasonable time.
	const slow = first > 1000
	if (!slow) {
		await sleep(80)
		await answer()
	}
	const [warm, edit] = [/** @type {number[]} */ ([]), /** @type {number[]} */ ([])]
	for (let i = 0; i < (slow ? 1 : 15); i++) {
		const t = performance.now()
		await answer()
		warm.push(performance.now() - t)
	}
	const original = readFileSync(project.edit)
	let affected = 0
	for (let i = 0; i < (slow ? 1 : 9); i++) {
		writeFileSync(project.edit, `${original}// ${i}\n`)
		const t = performance.now()
		affected = await answer()
		edit.push(performance.now() - t)
	}
	writeFileSync(project.edit, original)
	console.log(JSON.stringify({ ...spent, warm: median(warm), edit: median(edit), affected, total }))
}

/** Drops the project's pages from the page cache of this machine, and nothing else. @param {string} root */
const evict = (root) => {
	const script =
		'import os,sys\nfor d,_,fs in os.walk(sys.argv[1]):\n for f in fs:\n  if f.endswith(".sol"):\n   h=os.open(d+"/"+f,os.O_RDONLY); os.fdatasync(h); os.posix_fadvise(h,0,0,os.POSIX_FADV_DONTNEED); os.close(h)'
	return spawnSync('python3', ['-I', '-c', script, root]).status === 0
}

// biome-ignore format: a table
const main = () => {
	const rounds = Number(process.argv[2] ?? 7)
	const only = process.argv[3]?.split(',')
	const corpus = path.resolve(process.env['SOLGRAPH_CORPUS'] ?? 'missing')
	/** @param {string} name @param {string} root @param {string[]} entries @param {string} edit @returns {Project} */
	const project = (name, root, entries, edit) => ({ name, root, entries, edit: path.join(root, edit), files: openGraph({ root, entries }).refresh().entries })
	const modules = (/** @type {string[]} */ ...names) => names.map((name) => `node_modules/${name}`)
	const projects = [
		() => project('small', corpus, modules('@openzeppelin/contracts/token'), 'node_modules/@openzeppelin/contracts/utils/Context.sol'),
		() => project('openzeppelin', corpus, modules('@openzeppelin/contracts', '@openzeppelin/contracts-upgradeable'), 'node_modules/@openzeppelin/contracts/utils/Context.sol'),
		() => project('all-packages', corpus, modules('@openzeppelin/contracts', '@openzeppelin/contracts-upgradeable', '@uniswap/v4-core/src', '@uniswap/v4-periphery/src', 'solady/src', '@chainlink/contracts/src'), 'node_modules/@openzeppelin/contracts/utils/Context.sol'),
		() => project('synthetic-10k', fixture('10000', (dir) => synthesize(dir, 10_000)), ['contracts/m0'], 'lib/m199/C9999.sol'),
	]
	for (const [i, make] of projects.entries()) {
		if (only && !only.includes(/** @type {string} */ (['small', 'openzeppelin', 'all-packages', 'synthetic-10k'][i]))) continue
		const p = make()
		const { stats } = openGraph({ root: p.root, entries: p.entries }).refresh()
		const bytes = stats.bytes / 1e6
		console.log(`\n### ${p.name}: ${p.files.length} entries, ${stats.files} files, ${bytes.toFixed(1)} MB\n`)
		console.log('| design | n | cold process | first answer | first, CPU | first, evicted pages | warm refresh | after one edit | affected | RSS MB |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
		/** @type {Map<string, Record<string, number>[]>} */
		const samples = new Map(DESIGNS.map((design) => [design, []]))
		for (let round = 0; round < rounds; round++) {
			for (let k = 0; k < DESIGNS.length; k++) {
				const design = /** @type {string} */ (DESIGNS[(k + round) % DESIGNS.length])
				const mine = /** @type {Record<string, number>[]} */ (samples.get(design))
				if (mine.length > 1 && /** @type {number} */ (mine[0]?.['first']) > 3000) continue
				const run = (/** @type {Record<string, string>} */ env) => {
					const started = performance.now()
					const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--sample', design], { encoding: 'utf8', input: JSON.stringify(p), env: { ...process.env, ...env } })
					if (child.status !== 0) return undefined
					return { ...JSON.parse(child.stdout), cold: performance.now() - started }
				}
				const full = run({})
				if (!full) continue
				const quick = run({ ONLY_FIRST: '1' })
				const evicted = full.first < 1000 && evict(p.root) ? run({ ONLY_FIRST: '1' }) : undefined
				mine.push({ ...full, cold: quick.cold, evicted: evicted?.first ?? Number.NaN })
			}
		}
		for (const [design, all] of samples) {
			if (all.length === 0) {
				console.log(`| ${design} | 0 | not available |`)
				continue
			}
			const show = (/** @type {string} */ key) => {
				const v = all.map((s) => /** @type {number} */ (s[key]))
				if (v.some(Number.isNaN)) return 'not run'
				const digits = median(v) < 10 ? 2 : median(v) < 100 ? 1 : 0
				return `${median(v).toFixed(digits)} (${Math.min(...v).toFixed(digits)} to ${Math.max(...v).toFixed(digits)})`
			}
			const affected = median(all.map((s) => /** @type {number} */ (s['affected'])))
			console.log(`| ${design} | ${all.length} | ${['cold', 'first', 'cpu', 'evicted', 'warm', 'edit'].map(show).join(' | ')} | ${affected < 0 ? 'no answer' : affected} | ${median(all.map((s) => /** @type {number} */ (s['rss']))).toFixed(0)} |`)
		}
	}
}

if (process.argv[2] === '--sample')
	await sample(/** @type {string} */ (process.argv[3]), JSON.parse(readFileSync(0, 'utf8')))
else if (statSync(path.join(process.env['SOLGRAPH_CORPUS'] ?? '', 'node_modules'), { throwIfNoEntry: false })) main()
else console.error('set SOLGRAPH_CORPUS to a directory with node_modules, see README.md')
