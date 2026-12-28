import { succeed } from 'effect/Effect'
import { beforeAll, expect, it, vi } from 'vitest'
import { bunPluginTevm } from './index.js'
import { compiled, type Graph, type Hooks, install } from './testing-utils.hooks.js'
import { calls, compile, contents, file, reads, reset } from './testing-utils.inventory.js'

let graph: Graph | undefined
vi.mock('./bunFile.js', () => ({ file: (path: string) => file(path) }))
vi.mock('@tevm/base-bundler', () => ({
	bundler: () => ({
		resolveEsmModule: async (path: string, dir: string, ast: boolean, bytecode: boolean) =>
			graph ?? compile(path, dir, ast, bytecode),
	}),
}))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('@tevm/config', () => ({ loadConfig: () => succeed({ cacheDir: 'cache' }), defaultConfig: {} }))
vi.mock('@tevm/solc', () => ({ createSolc: vi.fn() }))
const suffix = ['.ts', '.js', '.mjs', '.cjs', '.d.ts']
let host: Hooks
beforeAll(async () => {
	host = await install(bunPluginTevm({}))
})

const seed = Number(process.env['TEST_SEED'] ?? 0x75a817) >>> 0
const runs = Math.max(1, Number(process.env['FUZZ_RUNS'] ?? 100))
function random(salt: number) {
	let n = (seed ^ salt) >>> 0
	return (size: number) => {
		n = (Math.imul(n, 1664525) + 1013904223) >>> 0
		return Math.floor((n * size) / 4294967296)
	}
}
it(`sidecar edit histories match a ranked inventory with revisions (seed ${seed})`, async () => {
	graph = undefined
	const next = random(1)
	for (let i = 0; i < runs; i++) {
		reset()
		const ranks = new Map<number, string>()
		const trace: number[] = []
		for (let step = 0; step < 12; step++) {
			const rank = next(5)
			const path = `Input.sol${suffix[rank]}`
			if (next(3) === 0) {
				trace.push(-rank - 1)
				contents.delete(path)
				ranks.delete(rank)
			} else {
				trace.push(rank + 1)
				const body = `edition-${step}`
				contents.set(path, body)
				if (rank < 4) ranks.set(rank, body)
			}
			const best = Math.min(...ranks.keys())
			const result = await host.load('Input.sol')
			expect(result.contents, JSON.stringify({ seed, i, trace })).toBe(ranks.get(best) ?? 'plain')
			expect(result.watchFiles).toEqual([Number.isFinite(best) ? `Input.sol${suffix[best]}` : 'Input.sol'])
		}
	}
})
it(`generated script names with dotted stems select bytecode solely from the final suffix (seed ${seed})`, async () => {
	graph = undefined
	const next = random(2)
	for (let i = 0; i < runs; i++) {
		reset()
		const stem = Array.from(
			{ length: next(6) + 1 },
			() => ['s', 'scripts', 'contract', 'v2', 'Gallery 1', '試作'][next(6)],
		).join('.')
		const scripted = next(2) === 1
		const path = `folder.s.sol/${stem}.entry${scripted ? '.s.sol' : '.sol'}`
		await host.load(path)
		expect(calls, JSON.stringify({ seed, i, path })).toEqual([[path, scripted]])
	}
})
it(`sparse generated module maps retain ordered local paths independently of alias spelling (seed ${seed})`, async () => {
	const next = random(3)
	reset()
	for (let i = 0; i < runs; i++) {
		const local: string[] = []
		const modules: Record<string, { id: string }> = {}
		for (let n = next(30); n > 0; n--) {
			const dep = next(3) === 0
			const id = [dep ? 'node_modules' : 'src', `pkg${next(3)}`, `Page${n}.sol`].join(next(2) ? '/' : '\\')
			if (!dep) local.push(id)
			modules[`alias-${n}`] = { id }
		}
		graph = { ...compiled('generated'), modules }
		expect((await host.load('Entry.sol')).watchFiles, JSON.stringify({ seed, i, modules })).toEqual(local)
	}
})
it(`a batch of same-stem modules in different folders can compile or redirect independently (seed ${seed})`, async () => {
	graph = undefined
	const next = random(4)
	for (let i = 0; i < runs; i++) {
		reset()
		const ids = Array.from({ length: 2 + next(6) }, (_, n) => `project ${n}/Page.sol`)
		const expected = ids.map((id) => {
			const choice = next(5)
			if (choice === 4) return { contents: 'plain', watchFiles: [id] }
			const path = id + suffix[choice]
			contents.set(path, `manual ${id}`)
			return { contents: `manual ${id}`, watchFiles: [path], loader: choice === 0 ? 'ts' : 'js' }
		})
		const results = await Promise.all(ids.map((id) => host.load(id)))
		expect(results, JSON.stringify({ seed, i })).toEqual(expected)
	}
})
it(`selected sidecar source is returned verbatim for generated Unicode and line breaks (seed ${seed})`, async () => {
	graph = undefined
	const next = random(5)
	for (let i = 0; i < runs; i++) {
		reset()
		const body = Array.from({ length: next(100) }, () => ['🌻', '\r\n', '\n', 'β', '\t', ' ', '.', 'a'][next(8)]).join(
			'',
		)
		const selected = `Page.sol${suffix[next(4)]}`
		contents.set(selected, body)
		expect((await host.load('Page.sol')).contents, JSON.stringify({ seed, i, selected })).toBe(body)
		expect(reads).toEqual([selected])
		expect(calls).toEqual([])
	}
})
