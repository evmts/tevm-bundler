import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fao } from './fao.js'
import { adapter, type HostResolve, native } from './testing-utils.adapter.js'

const seed = Number(process.env['TEST_SEED'] ?? 0x1ab77e) >>> 0
const runs = Math.max(1, Number(process.env['FUZZ_RUNS'] ?? 100))
const root = process.cwd()
const extensions = ['.ts', '.js', '.mjs', '.cjs']
function random(salt: number) {
	let state = (seed ^ salt) >>> 0
	const index = (count: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * count)
	}
	const name = () => `${['Palette', 'Widget', 'Gallery 2', 'Présentation', '図', 'demo.s'][index(6)]}_${index(1000)}`
	return { index, name }
}
afterEach(() => {
	vi.restoreAllMocks()
})

it(`generated parent-relative imports select only the runtime at their importer-specific destination (seed ${seed})`, async () => {
	const { index, name } = random(1)
	const files = new Set<string>()
	vi.spyOn(fao, 'existsSync').mockImplementation((p) => files.has(p))
	const p = adapter('rspack')
	for (let i = 0; i < runs; i++) {
		const base = join(root, name())
		const filename = `${name()}.sol`
		const depth = index(5)
		const dirs = Array.from({ length: depth }, name)
		const importer = join(base, ...dirs, 'app.ts')
		const specifier = (depth ? '../'.repeat(depth) : './') + filename
		const selected = join(base, filename) + extensions[index(4)]
		files.clear()
		files.add(selected)
		files.add(`${join(root, filename)}.ts`)
		expect(await p.resolveId.call({}, specifier, importer), JSON.stringify({ seed, i, importer, specifier })).toBe(
			selected,
		)
	}
})
it(`generated sidecar install and removal histories agree with the best available rank (seed ${seed})`, async () => {
	const { index, name } = random(2)
	const p = adapter('webpack')
	const files = new Set<string>()
	vi.spyOn(fao, 'existsSync').mockImplementation((path) => files.has(path))
	for (let i = 0; i < runs; i++) {
		const id = join(root, `${name()}.sol`)
		const ranks = new Set<number>()
		files.clear()
		const trace: number[] = []
		for (let step = 0; step < 10; step++) {
			const rank = index(4)
			const installing = index(2) > 0
			trace.push(installing ? rank + 1 : -(rank + 1))
			const filename = id + extensions[rank]
			if (installing) {
				files.add(filename)
				ranks.add(rank)
			} else {
				files.delete(filename)
				ranks.delete(rank)
			}
			const expected = ranks.size === 0 ? null : id + extensions[Math.min(...ranks)]
			expect(await p.resolveId.call({}, id), JSON.stringify({ seed, i, trace })).toBe(expected)
		}
	}
})
it(`generated aliases preserve the exact host options and do not leak nested changes (seed ${seed})`, async () => {
	const { name, index } = random(3)
	const p = adapter('vite')
	const resolve = vi.fn<HostResolve>().mockResolvedValue(null)
	for (let i = 0; i < runs; i++) {
		const id = `@ui/${name()}.sol`
		const from = join(root, `${name()}.ts`)
		const opts = {
			isEntry: Boolean(index(2)),
			custom: { target: name(), chunk: index(100) },
			skipSelf: Boolean(index(2)),
		}
		const copy = structuredClone(opts)
		await p.resolveId.call({ resolve }, id, from, opts)
		expect(resolve).toHaveBeenLastCalledWith(id, from, { ...copy, skipSelf: true })
		expect(opts).toEqual(copy)
	}
})
it(`generated native requests preserve the original host routing coordinates (seed ${seed})`, async () => {
	const { name, index } = random(4)
	const seen: string[][] = []
	const { sidecar } = native(async (path, options) => {
		seen.push([path, options.importer, options.resolveDir, options.kind, options.namespace])
		return { path, namespace: 'virtual', external: false, errors: [] }
	})
	const expected: string[][] = []
	for (let i = 0; i < runs; i++) {
		const path = `${name()}.sol`
		const importer = join(root, `${name()}.ts`)
		const resolveDir = join(root, name())
		const kind = ['require-call', 'import-statement', 'dynamic-import'][index(3)]!
		const namespace = name()
		expected.push([path, importer, resolveDir, kind, namespace])
		await sidecar.invoke({ path, importer, resolveDir, kind, namespace })
	}
	expect(seen).toEqual(expected)
})
it(`concurrent alias fan-out maintains independent sidecar results in caller order (seed ${seed})`, async () => {
	const { name, index } = random(5)
	const p = adapter('rollup')
	const runtime = new Set<string>()
	vi.spyOn(fao, 'existsSync').mockImplementation((path) => runtime.has(path))
	for (let i = 0; i < runs; i++) {
		const sources = Array.from({ length: 2 + index(6) }, (_, n) => join(root, String(n), `${name()}.sol`))
		runtime.clear()
		const expected = sources.map((id) => (index(3) === 0 ? null : id + extensions[index(4)]))
		for (const path of expected) if (path) runtime.add(path)
		const outputs = await Promise.all(
			sources.map((id, n) => p.resolveId.call({ resolve: async () => ({ id }) }, '@app/Widget.sol', String(n))),
		)
		expect(outputs, JSON.stringify({ seed, i, sources })).toEqual(expected)
	}
})
