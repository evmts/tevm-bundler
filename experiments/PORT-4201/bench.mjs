/**
 * node bench.mjs <empty output directory> <@openzeppelin/contracts directory> [native binding .node] [entries] [repeats]
 * Applies the same edits to one project per bundler and reports the time until every module is current.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { compileBatch, counters, createBetter, createImpact, createToday, timeResolvers } from './bundle.mjs'
import { createProject, edits } from './project.mjs'

const [outArg, openzeppelin, nativePath, count = '12', repeats = '3'] = process.argv.slice(2)
const out = path.resolve(outArg)
const native = nativePath && nativePath !== '-' ? createRequire(import.meta.url)(path.resolve(nativePath)) : undefined
const median = (/** @type {number[]} */ values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
fs.mkdirSync(out, { recursive: true })

/** @type {Record<string, Record<string, { ms: number[], solc: number[], changed: number[] }>>} */
const results = {}
/** Time from the edit until compiler errors for the whole project are known. @type {Record<string, number[]>} */
const diagnosed = {}
const names = ['today', ...(native ? ['better'] : []), 'impact']
const record = (
	/** @type {string} */ row,
	/** @type {string} */ who,
	/** @type {number} */ ms,
	/** @type {number} */ solc,
	/** @type {number} */ changed,
) => {
	results[row] ??= {}
	results[row][who] ??= { ms: [], solc: [], changed: [] }
	results[row][who].ms.push(ms)
	results[row][who].solc.push(solc)
	results[row][who].changed.push(changed)
}
const strip = (/** @type {Map<string, string>} */ modules, /** @type {string} */ cwd) =>
	[...modules].map(([entry, code]) => [path.relative(cwd, entry), code])

for (let round = 0; round < Number(repeats); round++) {
	const lanes = names.map((name) => {
		const project = createProject(path.join(out, `${name}-${round}`), openzeppelin, Number(count))
		const store = path.join(project.cwd, 'impact.json')
		const make = () => {
			if (name === 'today') return createToday(project, '.tevm')
			if (name === 'better') return createBetter(project, native)
			const impact = createImpact(project, store)
			return Object.assign((/** @type {string[] | undefined} */ changed) => impact.run(changed), {
				check: impact.check,
			})
		}
		return { name, project, make, run: make(), last: /** @type {Map<string, string>} */ (new Map()) }
	})
	const step = async (/** @type {string} */ row, /** @type {string[]} */ changed) => {
		/** @type {unknown} */
		let reference
		// Rotate the order so that no bundler always runs first.
		for (let i = 0; i < lanes.length; i++) {
			const lane = lanes[(i + round) % lanes.length]
			const solcBefore = counters.solcRuns
			const start = performance.now()
			const modules = await lane.run(changed.map((file) => path.join(lane.project.cwd, file)))
			const ms = performance.now() - start
			const changedModules = [...modules].filter(([entry, code]) => lane.last.get(entry) !== code).length
			record(row, lane.name, ms, counters.solcRuns - solcBefore, changedModules)
			if ('check' in lane.run) {
				const checkStart = performance.now()
				assert.deepEqual(/** @type {{ check: () => string[] }} */ (lane.run).check(), [])
				;(diagnosed[row] ??= []).push(ms + performance.now() - checkStart)
			}
			lane.last = modules
			const current = strip(modules, lane.project.cwd)
			reference ??= current
			assert.deepEqual(current, reference, `${lane.name} differs after "${row}"`)
		}
	}
	// Discarded: loads and warms the compiler for every lane.
	compileBatch({ 'W.sol': { content: '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0; contract W {}' } }, [
		'W.sol',
	])
	await step('first build', [])
	await step('no edit', [])
	for (const { name, file, edit, abi } of edits) {
		for (const { project } of lanes) {
			const target = path.join(project.cwd, file)
			const before = fs.readFileSync(target, 'utf8')
			const after = edit(before)
			assert.notEqual(after, before, name)
			fs.writeFileSync(target, after)
		}
		await step(name, [file])
		for (const lane of names) assert.equal(results[name][lane].changed.at(-1) !== 0, abi, `${name}: ${lane}`)
	}
	// A branch switch or CI cache restore: same text, new timestamps, new process state.
	for (const lane of lanes) {
		const later = new Date(Date.now() + 5000)
		for (const file of fs.readdirSync(lane.project.cwd, { recursive: true, encoding: 'utf8' })) {
			if (file.endsWith('.sol')) fs.utimesSync(path.join(lane.project.cwd, file), later, later)
		}
		lane.run = lane.make()
	}
	await step('restart with new timestamps', [])
}

const rows = Object.entries(results).map(([row, lanes]) => {
	/** @type {Record<string, string | number>} */
	const line = { step: row, 'modules changed': lanes.today.changed[0] }
	for (const name of names) {
		const { ms, solc } = lanes[name]
		line[name] = `${median(ms).toFixed(1)} ms / ${median(solc)} solc`
		line[`${name} range`] = `${Math.min(...ms).toFixed(1)}-${Math.max(...ms).toFixed(1)}`
	}
	line['impact + check'] = `${median(diagnosed[row]).toFixed(1)} ms`
	return line
})
console.table(rows)
const resolvers = await timeResolvers(createProject(path.join(out, 'resolvers'), openzeppelin, Number(count)), native)
console.table(
	Object.entries(resolvers).map(([name, ms]) => ({
		'resolve only': name,
		'median ms': median(ms).toFixed(1),
		range: `${Math.min(...ms).toFixed(1)}-${Math.max(...ms).toFixed(1)}`,
	})),
)
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, diagnosed, resolvers }, null, '\t'))
