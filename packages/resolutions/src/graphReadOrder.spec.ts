import { resolve } from 'node:path'
import { flip, runPromise, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { moduleFactory } from './moduleFactory.js'
import type { FileAccessObject, ModuleInfo } from './types.js'

const names = ['Entry', 'A', 'B'] as const
type Name = (typeof names)[number]
type Edges = readonly Name[]
type Graph = { Entry: Edges; A: Edges | undefined; B: Edges | undefined }

// One empty row, three single imports and nine ordered pairs, including repeats.
const rows: Edges[] = [[], ...names.map((x) => [x]), ...names.flatMap((x) => names.map((y) => [x, y]))]
const dependencies = [undefined, ...rows] // Only the non-entry files can be missing.

const base = resolve('/project').replaceAll('\\', '/')
// Only the supplied key contains the redundant segment and mixed separators.
const ids = { Entry: `${base}/draft/..\\Entry.sol`, A: `${base}/A.sol`, B: `${base}/B.sol` }
const mappings = { 'pkg/': `${base}/` }
const unit = (name: string, paths: string[]) =>
	[`pragma solidity ^0.8.20; // ${name}`, ...paths.map((path) => `import ${JSON.stringify(path)};`)].join('\n')

// Parallel edges use different spellings for the same dependency.
function raw(name: Name, edges: Edges) {
	const paths = edges.map((to, i) => `${i === 0 ? './' : 'pkg/'}${to}.sol`)
	return unit(name, paths)
}

function reader(files: Map<string, string>) {
	const reads: string[] = []
	const missing = new Error('Missing dependency')
	const read = (path: string) => {
		reads.push(path)
		const source = files.get(path)
		if (source === undefined) throw missing
		return source
	}
	const fao: FileAccessObject = {
		readFile: async (path) => read(path),
		readFileSync: read,
		exists: async (path) => files.has(path),
		existsSync: (path) => files.has(path),
	}
	return { fao, reads, missing }
}

function* graphs(): Generator<Graph> {
	for (const Entry of rows) {
		for (const A of dependencies) {
			for (const B of dependencies) yield { Entry, A, B }
		}
	}
}

// Two hops suffice on three vertices (see verify/graphReadOrder.smt2).
// Direct imports are read in declaration order and expanded last edge first.
// After those direct reads at most one more ID can be discovered, so its
// position is independent of which sibling we expand first.
function model(graph: Graph) {
	const direct = graph.Entry
	const reachable = new Set<Name>(['Entry', ...direct, ...direct.flatMap((n) => graph[n] ?? [])])
	const attempts: string[] = []
	for (const name of reachable) {
		if (name === 'Entry') continue
		attempts.push(ids[name])
		if (!graph[name]) return { attempts }
	}

	const order = new Set<Name>(['Entry', ...[...direct].reverse(), ...reachable])
	const modules: [string, ModuleInfo][] = []
	for (const name of order) {
		const id = ids[name]
		const edges = graph[name]!
		const importedIds = edges.map((to) => ids[to])
		modules.push([id, { id, importedIds, rawCode: raw(name, edges), code: unit(name, importedIds) }])
	}
	return { attempts, modules }
}

describe('source reads for an unsaved entry', { timeout: 30_000 }, () => {
	it.each([true, false])('checks all three-file graphs with up to two imports per file (sync %s)', async (sync) => {
		let checked = 0
		for (const graph of graphs()) {
			const label = JSON.stringify(graph)
			const files = new Map<string, string>()
			if (graph.A) files.set(ids.A, raw('A', graph.A))
			if (graph.B) files.set(ids.B, raw('B', graph.B))
			const { fao, reads, missing } = reader(files)
			const task = moduleFactory(ids.Entry, raw('Entry', graph.Entry), mappings, [], fao, sync)
			const expected = model(graph)

			if (expected.modules) {
				const actual = sync ? runSync(task) : await runPromise(task)
				expect([...actual], label).toStrictEqual(expected.modules)
			} else {
				const error = sync ? runSync(flip(task)) : await runPromise(flip(task))
				expect(error._tag, label).toBe('ReadFileError')
				expect(error.cause, label).toBe(missing)
			}
			expect(reads, label).toEqual(expected.attempts)
			checked++
		}
		expect(checked).toBe(13 * 14 * 14)
	})

	it.each([true, false])('a repeated alias changes which pending dependency fails first (sync %s)', async (sync) => {
		const files = new Map([
			[ids.A, unit('A', ['./Entry.sol', './Missing.sol'])],
			[ids.B, 'contract MissingPragma {}'],
		])
		const { fao, reads, missing } = reader(files)
		const fail = (paths: string[]) => {
			const task = flip(moduleFactory(ids.Entry, unit('Entry', paths), mappings, [], fao, sync))
			return sync ? runSync(task) : runPromise(task)
		}

		// Reads follow statement order, but the last edge is expanded first.
		const pair = ['./A.sol', './B.sol']
		expect((await fail(pair))._tag).toBe('NoPragmaFoundError')
		expect(reads).toEqual([ids.A, ids.B])
		reads.length = 0
		const error = await fail([...pair, 'pkg/A.sol'])
		expect(error._tag).toBe('ReadFileError')
		expect(error.cause).toBe(missing)
		expect(reads).toEqual([ids.A, ids.B, `${base}/Missing.sol`])
	})
})
