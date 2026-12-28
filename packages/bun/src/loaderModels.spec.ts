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

const expected = (path: string, mask: number) => {
	const ext = mask & 1 ? '.ts' : mask & 2 ? '.js' : mask & 4 ? '.mjs' : mask & 8 ? '.cjs' : undefined
	return ext === undefined
		? { contents: path === 'Page.s.sol' ? 'script' : 'plain', watchFiles: [path] }
		: { contents: `module${ext}`, loader: ext === '.ts' ? 'ts' : 'js', watchFiles: [path + ext] }
}
const populate = (path: string, mask: number) => {
	reset()
	for (const [i, ext] of suffix.entries()) if (mask & (1 << i)) contents.set(path + ext, `module${ext}`)
}
it('all 64 plain and script inventories choose the correct loader, content, and watch target', async () => {
	graph = undefined
	for (const path of ['Page.sol', 'Page.s.sol']) {
		for (let mask = 0; mask < 32; mask++) {
			populate(path, mask)
			expect(await host.load(path), String(mask)).toStrictEqual(expected(path, mask))
			expect(calls).toHaveLength(mask % 16 === 0 ? 1 : 0)
			expect(reads).toHaveLength(mask % 16 === 0 ? 0 : 1)
		}
	}
})
it('all 160 single-file changes on the same build follow the new inventory', async () => {
	graph = undefined
	const path = 'Page.sol'
	for (let mask = 0; mask < 32; mask++) {
		for (const [bit, ext] of suffix.entries()) {
			populate(path, mask)
			expect(await host.load(path)).toEqual(expected(path, mask))
			if (mask & (1 << bit)) contents.delete(path + ext)
			else contents.set(path + ext, `module${ext}`)
			expect(await host.load(path)).toEqual(expected(path, mask ^ (1 << bit)))
		}
	}
})
it('all sixteen graph membership patterns retain the local subsequence in order', async () => {
	reset()
	for (let bits = 0; bits < 16; bits++) {
		const paths = Array.from({ length: 4 }, (_, i) => `${(bits & (1 << i) ? 'node_modules/ui/' : 'src/') + i}.sol`)
		graph = compiled('out', ...paths)
		const result = await host.load('Root.sol')
		expect(result.watchFiles).toEqual(paths.filter((p) => p.startsWith('src/')))
	}
})
it('every two-entry inventory pair has isolated watch files and loader selection', async () => {
	graph = undefined
	for (let a = 0; a < 16; a++) {
		for (let b = 0; b < 16; b++) {
			populate('Page.sol', a)
			for (const [i, ext] of suffix.entries()) if (b & (1 << i)) contents.set(`Page.s.sol${ext}`, `module${ext}`)
			const pair = await Promise.all([host.load('Page.sol'), host.load('Page.s.sol')])
			expect(pair).toEqual([expected('Page.sol', a), expected('Page.s.sol', b)])
		}
	}
})
it('all 24 probe completion permutations agree on the winner', async () => {
	graph = undefined
	const permutations = (ids: string[]): string[][] =>
		ids.length === 0
			? [[]]
			: ids.flatMap((id) => permutations(ids.filter((x) => x !== id)).map((tail) => [id, ...tail]))
	const { bunFileAccesObject: fs } = await import('./index.js')
	const probe = vi.spyOn(fs, 'exists')
	try {
		for (const order of permutations(suffix.slice(0, 4))) {
			populate('Page.sol', 14)
			const gates = new Map<string, (hit: boolean) => void>()
			probe.mockImplementation(
				(path) =>
					new Promise<boolean>((done) => {
						gates.set(path, done)
					}),
			)
			const result = host.load('Page.sol')
			for (const ext of order) {
				const name = `Page.sol${ext}`
				gates.get(name)!(contents.has(name))
				await Promise.resolve()
			}
			expect(await result, order.join(',')).toEqual(expected('Page.sol', 14))
		}
	} finally {
		probe.mockRestore()
	}
})
