import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adapter, native } from './testing-utils.adapter.js'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const original = `${header}contract Book { uint256 public pages; }`
let root: string
let id: string
let serial = 0
beforeEach(() => {
	const dir = fileURLToPath(new URL('../tmp/', import.meta.url))
	mkdirSync(dir, { recursive: true })
	root = mkdtempSync(join(dir, 'reload-'))
	id = join(root, 'Book.sol')
	vi.spyOn(process, 'cwd').mockReturnValue(root)
	writeFileSync(
		join(root, 'tsconfig.json'),
		JSON.stringify({ compilerOptions: { plugins: [{ name: '@tevm/ts-plugin' }] } }),
	)
	writeFileSync(id, original)
})
afterEach(() => {
	vi.restoreAllMocks()
	rmSync(root, { recursive: true, force: true })
})
const cache = (file: string) => join(root, '.tevm', 'Book.sol', file)
const load = async () => {
	const plugin = adapter('rollup')
	await plugin.buildStart()
	const watched: string[] = []
	const code = await plugin.load.call(
		{
			addWatchFile: (path) => {
				watched.push(path)
			},
		},
		id,
	)
	await vi.waitFor(
		() => {
			expect(JSON.parse(readFileSync(cache('metadata.json'), 'utf8'))).toHaveProperty('artifactsHash')
			expect(readFileSync(cache('contract.mjs'), 'utf8')).toBe(code)
		},
		{ timeout: 5000 },
	)
	const out = join(root, `generated-${serial++}.mjs`)
	writeFileSync(out, code)
	const mod = await import(/* @vite-ignore */ pathToFileURL(out).href)
	return { code, mod, watched }
}
const consume = async (path: unknown) => {
	if (typeof path !== 'string') throw new Error('Expected runtime file')
	return import(/* @vite-ignore */ pathToFileURL(path).href)
}

it('a declaration-only project still builds a usable read action through the public factory', async () => {
	writeFileSync(`${id}.d.ts`, 'export declare const Book: unknown')
	const p = adapter('rspack')
	expect(await p.resolveId.call({}, './Book.sol', join(root, 'index.ts'))).toBeNull()
	expect(p.loadInclude(id)).toBe(true)
	const { mod } = await load()
	expect(mod.Book.read.pages()).toMatchObject({ functionName: 'pages' })
}, 60000)
it('a handwritten ESM sidecar takes over after a cached build and removal restores compiled exports', async () => {
	const cold = await load()
	writeFileSync(`${id}.mjs`, 'export const Book = {label:"manual"}')
	const p = adapter('webpack')
	const selected = await p.resolveId.call({}, id)
	expect((await consume(selected)).Book.label).toBe('manual')
	expect(p.loadInclude(id)).toBe(false)
	unlinkSync(`${id}.mjs`)
	expect(p.loadInclude(id)).toBe(true)
	const restored = await load()
	expect(restored.code).toBe(cold.code)
	expect(restored.mod.Book.read.pages().functionName).toBe('pages')
}, 60000)
it('the real native resolution result imports the ESM sidecar ahead of an installed CommonJS companion', async () => {
	writeFileSync(`${id}.mjs`, 'export const marker="esm"')
	writeFileSync(`${id}.cjs`, 'exports.marker="common"')
	const { sidecar } = native(async () => ({ path: id, namespace: 'file', errors: [], external: false }))
	const selected = await sidecar.invoke({
		path: 'book/Book.sol',
		importer: join(root, 'index.ts'),
		resolveDir: root,
		namespace: 'file',
		kind: 'import-statement',
	})
	expect((await consume(selected?.path)).marker).toBe('esm')
	expect(existsSync(cache('metadata.json'))).toBe(false)
})
it('an alias can load a handwritten runtime even when its Solidity source is still incomplete', async () => {
	writeFileSync(id, `${header}contract Book {`)
	writeFileSync(`${id}.mjs`, 'export function page(n){return n+1}')
	const selected = await adapter('vite').resolveId.call(
		{ resolve: async () => ({ id }) },
		'@docs/Book.sol',
		join(root, 'app.ts'),
	)
	expect((await consume(selected)).page(4)).toBe(5)
	expect(existsSync(cache('metadata.json'))).toBe(false)
})
it('a warm build restores a missing generated file and preserves its complete watch graph', async () => {
	const base = join(root, 'Base.sol')
	writeFileSync(base, `${header}contract Base { string public title; }`)
	writeFileSync(id, `${header}import "./Base.sol"; contract Book is Base {}`)
	const cold = await load()
	unlinkSync(cache('contract.mjs'))
	const warm = await load()
	expect(warm.watched.sort()).toEqual([base, id].sort())
	expect(readFileSync(cache('contract.mjs'), 'utf8')).toBe(cold.code)
	expect(warm.mod.Book.read.title()).toMatchObject({ functionName: 'title' })
}, 60000)
it('an obsolete generated file is repaired from the valid persisted artifact', async () => {
	const cold = await load()
	writeFileSync(cache('contract.mjs'), 'export const oldEdition = true')
	const current = await load()
	expect(current.code).toBe(cold.code)
	expect(current.mod).not.toHaveProperty('oldEdition')
	expect(current.mod.Book.read.pages().functionName).toBe('pages')
}, 60000)
it('editing a dependency replaces inherited actions in a fresh consumer build', async () => {
	const base = join(root, 'Base.sol')
	writeFileSync(base, `${header}contract Base { uint public qty; }`)
	writeFileSync(id, `${header}import "./Base.sol"; contract Book is Base {}`)
	const first = await load()
	expect(first.mod.Book.read.qty().functionName).toBe('qty')
	writeFileSync(base, `${header}contract Base { uint public chapters; }`)
	const second = await load()
	expect(second.mod.Book.read.chapters().functionName).toBe('chapters')
	expect(second.mod.Book.humanReadableAbi).not.toEqual(expect.arrayContaining([expect.stringContaining('qty')]))
	expect(first.mod.Book.read.qty().functionName).toBe('qty')
}, 60000)
it('a repaired dependency can be rebuilt after a failed first compilation', async () => {
	const base = join(root, 'Base.sol')
	writeFileSync(id, `${header}import "./Base.sol"; contract Book is Base {}`)
	writeFileSync(base, `${header}contract Base {`)
	const p = adapter('rollup')
	await p.buildStart()
	const error = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		await expect(p.load.call({ addWatchFile: vi.fn() }, id)).rejects.toThrow('Compilation failed')
	} finally {
		error.mockRestore()
	}
	writeFileSync(base, `${header}contract Base { bool public printed; }`)
	const repaired = await load()
	expect(repaired.watched).toContain(base)
	expect(repaired.mod.Book.read.printed().functionName).toBe('printed')
}, 60000)
