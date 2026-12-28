import { flip, runPromise, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { moduleFactory } from './index.js'
import type { FileAccessObject } from './types.js'
import { scanSolidityImports } from './utils/scanSolidityImports.js'

const root = '/workspace/App.sol'
const a = '/workspace/A.sol'
const b = '/workspace/B.sol'
const version = 'pragma solidity ^0.8.20;\n'
const imports = (...ids: string[]) => version + ids.map((id) => 'import "' + id + '";').join('\n')
const leaf = version + 'contract Leaf {}'

function fixture(initial: Record<string, string> = {}) {
	const files = new Map(Object.entries(initial))
	const reads: Array<[string, string, string]> = []
	const missing = new Error('Missing source')
	const get = (id: string, mode: string, encoding: string) => {
		reads.push([id, mode, encoding])
		const text = files.get(id)
		if (text === undefined) throw missing
		return text
	}
	const fao: FileAccessObject = {
		existsSync: (id) => files.has(id),
		exists: async (id) => files.has(id),
		readFileSync: (id, encoding) => get(id, 'sync', encoding),
		readFile: async (id, encoding) => get(id, 'async', encoding),
	}
	const build = (source: string, sync = true, mappings: Record<string, string> = {}) =>
		moduleFactory(root, source, mappings, [], fao, sync)
	return { files, fao, reads, missing, build }
}

describe('module identity and graph edges', () => {
	it('an unsaved entry does not need a disk read', () => {
		const { reads, build } = fixture()
		const graph = runSync(build(leaf))
		expect(reads).toEqual([])
		expect(graph.get(root)).toEqual({ id: root, rawCode: leaf, code: leaf, importedIds: [] })
	})

	it('duplicate imports remain separate edges to one target', () => {
		const { build } = fixture({ [a]: leaf })
		const graph = runSync(build(imports('./A.sol', './A.sol')))
		expect(graph.size).toBe(2)
		expect(graph.get(root)?.importedIds).toEqual([a, a])
	})

	it('a relative spelling and remapping can identify the same dependency', () => {
		const { build } = fixture({ [a]: leaf })
		const graph = runSync(build(imports('./A.sol', 'lib/A.sol'), true, { 'lib/': '/workspace/' }))
		expect([...graph.keys()]).toEqual([root, a])
		expect(graph.get(root)?.code).toBe(imports(a, a))
	})

	it('edges preserve clause order, independent of traversal order', () => {
		const { build } = fixture({ [a]: leaf, [b]: leaf })
		const graph = runSync(build(imports('./B.sol', './A.sol', './B.sol')))
		expect(graph.get(root)?.importedIds).toEqual([b, a, b])
	})

	it('same-basename contracts in sibling folders keep distinct contents', () => {
		const left = '/workspace/x/Token.sol'
		const right = '/workspace/y/Token.sol'
		const { build } = fixture({ [left]: version + 'contract X {}', [right]: version + 'contract Y {}' })
		const graph = runSync(build(imports('./x/Token.sol', './y/Token.sol')))
		expect(graph.get(left)?.rawCode).toContain('contract X')
		expect(graph.get(right)?.rawCode).toContain('contract Y')
	})

	it('a dependency resolves a sibling relative to itself, not the root', () => {
		const child = '/workspace/sub/Child.sol'
		const sibling = '/workspace/sub/A.sol'
		const { build } = fixture({ [child]: imports('./A.sol'), [sibling]: leaf, [a]: version })
		const graph = runSync(build(imports('./sub/Child.sol')))
		expect(graph.get(child)?.importedIds).toEqual([sibling])
		expect(graph.has(a)).toBe(false)
	})

	it('a shared dependency is expanded only once even with two incoming edges', () => {
		const shared = '/workspace/Shared.sol'
		const tail = '/workspace/Tail.sol'
		const { build, reads } = fixture({
			[a]: imports('./Shared.sol'),
			[b]: imports('./Shared.sol'),
			[shared]: imports('./Tail.sol'),
			[tail]: leaf,
		})
		const graph = runSync(build(imports('./A.sol', './B.sol')))
		expect(graph.get(shared)?.importedIds).toEqual([tail])
		expect(reads.filter(([name]) => name === shared)).toHaveLength(1)
		expect(reads.filter(([name]) => name === tail)).toHaveLength(1)
	})

	it.each(['sync', 'async'])('reads each dependency once across cycles to an unsaved entry (%s)', async (mode) => {
		const { build, reads } = fixture({ [a]: imports('./App.sol'), [b]: imports('./A.sol') })
		const draft = imports('./A.sol', './B.sol', 'lib/A.sol', './App.sol')
		const task = build(draft, mode === 'sync', { 'lib/': '/workspace/' })
		const graph = mode === 'sync' ? runSync(task) : await runPromise(task)

		expect(graph.get(root)).toMatchObject({ rawCode: draft, importedIds: [a, b, a, root] })
		expect(graph.get(a)?.importedIds).toEqual([root])
		expect(graph.get(b)?.importedIds).toEqual([a])
		expect([...graph.keys()]).toEqual([root, a, b])
		expect(reads).toEqual([
			[a, mode, 'utf8'],
			[b, mode, 'utf8'],
		])
	})

	it('a cycle back to the entry never replaces an unsaved entry with disk contents', () => {
		const { build } = fixture({ [a]: imports('./App.sol'), [root]: 'broken disk version' })
		const current = imports('./A.sol') + '\ncontract NewDraft {}'
		const graph = runSync(build(current))
		expect(graph.get(root)?.rawCode).toBe(current)
		expect(graph.get(a)?.importedIds).toEqual([root])
	})

	it('a cycle confined to dependencies does not hide a later outgoing edge', () => {
		const tail = '/workspace/Tail.sol'
		const { build } = fixture({ [a]: imports('./B.sol'), [b]: imports('./A.sol', './Tail.sol'), [tail]: leaf })
		const graph = runSync(build(imports('./A.sol')))
		expect(graph.get(b)?.importedIds).toEqual([a, tail])
		expect(graph.get(tail)?.rawCode).toBe(leaf)
	})

	it('a self-import through an alias resolves to the canonical entry', () => {
		const { build } = fixture({ [root]: leaf })
		const graph = runSync(build(imports('@app'), true, { '@app': root }))
		expect(graph.size).toBe(1)
		expect(graph.get(root)?.importedIds).toEqual([root])
		expect(graph.get(root)?.code).toBe(imports(root))
	})

	it('raw source survives rewriting at every depth', () => {
		const source = imports('./A.sol')
		const middle = imports('./B.sol')
		const graph = runSync(fixture({ [a]: middle, [b]: leaf }).build(source))
		expect(graph.get(root)).toMatchObject({ rawCode: source, code: imports(a) })
		expect(graph.get(a)).toMatchObject({ rawCode: middle, code: imports(b) })
		expect(graph.get(b)).toMatchObject({ rawCode: leaf, code: leaf })
	})

	it('rewritten Unicode import paths decode back to their graph ids', () => {
		const target = '/workspace/🍀/München.sol'
		const { build } = fixture({ [target]: leaf })
		const graph = runSync(build(imports('pkg/City.sol'), true, { 'pkg/City.sol': target }))
		const compiled = graph.get(root)?.code ?? ''
		expect(compiled).not.toContain('🍀')
		expect(scanSolidityImports(compiled).map((entry) => entry.path)).toEqual([target])
	})

	it('mixed version ranges remain specific to each source unit', () => {
		const old = 'pragma solidity >=0.6.0 <0.9.0;\ncontract Old {}'
		const graph = runSync(fixture({ [a]: old }).build(imports('./A.sol')))
		expect(graph.get(a)?.code).toBe(old)
		expect(graph.get(root)?.code).toContain(version)
	})

	it('a long linear chain does not require recursive graph construction', () => {
		const { build, files } = fixture()
		const depth = 600
		for (let i = 0; i < depth; i++)
			files.set('/workspace/' + i + '.sol', i === depth - 1 ? leaf : imports('./' + (i + 1) + '.sol'))
		const graph = runSync(build(imports('./0.sol')))
		expect(graph.size).toBe(depth + 1)
		expect(graph.get('/workspace/599.sol')?.code).toBe(leaf)
	})
})

describe('file access and failure recovery', () => {
	it('constructing a graph effect is lazy', () => {
		const { build, reads, files } = fixture()
		const task = build(imports('./A.sol'))
		expect(reads).toEqual([])
		files.set(a, leaf)
		expect(runSync(task).get(a)?.rawCode).toBe(leaf)
	})

	it('sync resolution reads every dependency with the synchronous UTF-8 adapter', () => {
		const { build, reads } = fixture({ [a]: imports('./B.sol'), [b]: leaf })
		runSync(build(imports('./A.sol')))
		expect(reads).toEqual([
			[a, 'sync', 'utf8'],
			[b, 'sync', 'utf8'],
		])
	})

	it('async mode awaits the promise adapter without consulting the sync reader', async () => {
		const { build, reads, fao } = fixture({ [a]: leaf })
		fao.readFileSync = () => {
			throw new Error('unexpected sync read')
		}
		const graph = await runPromise(build(imports('./A.sol'), false))
		expect(reads).toEqual([[a, 'async', 'utf8']])
		expect(graph.get(a)?.code).toBe(leaf)
	})

	it('an invalid entry pragma stops before reading any dependency', () => {
		const { build, reads } = fixture()
		const error = runSync(flip(build('import "./missing.sol";')))
		expect(error._tag).toBe('NoPragmaFoundError')
		expect(reads).toEqual([])
	})

	it('an invalid transitive source cannot be rescued by the entry pragma', async () => {
		const { build } = fixture({ [a]: imports('./B.sol'), [b]: '// pragma solidity ^0.8.0;' })
		const error = await runPromise(flip(build(imports('./A.sol'), false)))
		expect(error._tag).toBe('NoPragmaFoundError')
	})

	it('a failed dependency read preserves the underlying error across both modes', async () => {
		const { build, missing } = fixture({ [a]: imports('./B.sol') })
		const source = imports('./A.sol')
		const sync = runSync(flip(build(source)))
		const asyncFailure = await runPromise(flip(build(source, false)))
		for (const error of [sync, asyncFailure]) {
			expect(error._tag).toBe('ReadFileError')
			expect(error.cause).toBe(missing)
		}
	})

	it('a failed first direct read prevents later sibling reads', () => {
		const { build, reads } = fixture({ [b]: leaf })
		expect(runSync(flip(build(imports('./A.sol', './B.sol'))))._tag).toBe('ReadFileError')
		expect(reads.map(([name]) => name)).toEqual([a])
	})

	it('an empty decoded import rejects the whole statement set before reads', () => {
		const { build, reads } = fixture({ [a]: leaf })
		expect(runSync(flip(build(imports('./A.sol', ''))))._tag).toBe('ImportDoesNotExistError')
		expect(reads).toEqual([])
	})

	it('rerunning an effect after a missing source appears builds a complete graph', async () => {
		const { build, files } = fixture()
		const task = build(imports('./A.sol'), false)
		expect((await runPromise(flip(task)))._tag).toBe('ReadFileError')
		files.set(a, leaf)
		expect((await runPromise(task)).get(a)?.code).toBe(leaf)
	})

	it('a new run forgets removed transitive edges without mutating the first graph', () => {
		const { build, files } = fixture({ [a]: imports('./B.sol'), [b]: leaf })
		const task = build(imports('./A.sol'))
		const first = runSync(task)
		files.set(a, leaf)
		const next = runSync(task)
		expect(next.has(b)).toBe(false)
		expect(next.get(a)?.importedIds).toEqual([])
		expect(first.get(a)?.importedIds).toEqual([b])
	})

	it('concurrent runs of the same graph effect own independent result objects', async () => {
		const { build } = fixture({ [a]: leaf })
		const task = build(imports('./A.sol'), false)
		const [first, second] = await Promise.all([runPromise(task), runPromise(task)])
		first.get(root)?.importedIds.pop()
		first.delete(a)
		expect(second.get(root)?.importedIds).toEqual([a])
		expect(second.get(a)?.rawCode).toBe(leaf)
	})

	it('concurrent remapping tables do not leak between workspaces', async () => {
		const { build } = fixture({ [a]: leaf, [b]: leaf })
		const source = imports('token')
		const [left, right] = await Promise.all([
			runPromise(build(source, false, { token: a })),
			runPromise(build(source, false, { token: b })),
		])
		expect(left.get(root)?.importedIds).toEqual([a])
		expect(right.get(root)?.importedIds).toEqual([b])
	})
})
