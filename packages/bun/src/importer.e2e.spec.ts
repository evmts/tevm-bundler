import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Result } from './testing-utils.hooks.js'
import { diskFile, header, type Project, project } from './testing-utils.project.js'

vi.mock('./bunFile.js', () => ({ file: (path: string) => diskFile(path) }))

let p: Project
const file = 'Book.sol'
const original = `${header}contract Book { uint256 public pages; }`
interface Book {
	name: string
	read: Record<string, () => { functionName: string }>
	write: Record<string, (value: bigint) => { args: unknown[] }>
	bytecode?: string
}
const book = async (result: Result) => (await p.consume(result))['Book'] as Book
beforeEach(() => {
	p = project()
	p.write(file, original)
})
afterEach(() => p.close())

it('a declaration beside a plain source keeps the compiled read API available without bytecode', async () => {
	p.write(`${file}.d.ts`, 'export declare const Book: unknown')
	const result = await p.compile(file)
	const active = await book(result)
	expect(active.read['pages']!().functionName).toBe('pages')
	expect(active.bytecode).toBeUndefined()
	expect(result.watchFiles).toEqual([p.path(file)])
}, 60000)
it('a remapped dependency contributes methods and its real path to the result', async () => {
	p.write('remappings.txt', '@parts/=vendor/parts/\n')
	p.write('vendor/parts/Chapter.sol', `${header}contract Chapter { uint public chapters; }`)
	p.write(file, `${header}import {Chapter} from "@parts/Chapter.sol"; contract Book is Chapter {}`)
	const result = await p.compile(file)
	expect((await book(result)).read['chapters']!()).toMatchObject({ functionName: 'chapters' })
	expect(result.watchFiles).toContain(p.path('vendor/parts/Chapter.sol'))
}, 60000)
it('the script loader exposes a typed write action and creation bytecode to a real consumer', async () => {
	const id = 'Book.s.sol'
	p.write(id, `${header}contract Book { uint32 public count; function update(uint32 next) external {count=next;} }`)
	const active = await book(await p.compile(id))
	expect(active.write['update']!(42n)).toMatchObject({ functionName: 'update', args: [42n] })
	expect(active.bytecode).toMatch(/^0x[0-9a-f]+$/)
}, 60000)
it('a runtime override can take over from a warm cache and release it again', async () => {
	const first = await p.compile(file)
	p.write(`${file}.mjs`, 'export const Book = {name:"Manual"}')
	const live = await p.start()
	const override = await live.load(p.path(file))
	expect((await book(override)).name).toBe('Manual')
	expect(override.watchFiles).toEqual([p.path(`${file}.mjs`)])
	unlinkSync(p.path(`${file}.mjs`))
	const restored = await live.load(p.path(file))
	expect(restored.contents).toBe(first.contents)
	expect((await book(restored)).name).toBe('Book')
}, 60000)
it('a TypeScript sidecar can replace a work-in-progress source without writing a compiler cache', async () => {
	p.write(file, 'contract Book {')
	p.write(`${file}.ts`, 'export const title: string = "Draft"')
	const live = await p.start()
	expect(await live.load(p.path(file))).toStrictEqual({
		loader: 'ts',
		contents: 'export const title: string = "Draft"',
		watchFiles: [p.path(`${file}.ts`)],
	})
	expect(existsSync(p.cache(file, 'metadata.json'))).toBe(false)
})
it('a runtime in a real folder is reselected after removing the preferred file', async () => {
	p.write(`${file}.js`, 'export const version = 1')
	p.write(`${file}.mjs`, 'export const version = 2')
	const live = await p.start()
	expect((await p.consume(await live.load(p.path(file))))['version']).toBe(1)
	unlinkSync(p.path(`${file}.js`))
	expect((await p.consume(await live.load(p.path(file))))['version']).toBe(2)
})
it('a fresh plugin recovers a missing JavaScript module from the saved graph', async () => {
	p.write('Base.sol', `${header}contract Base { string public title; }`)
	p.write(file, `${header}import "./Base.sol"; contract Book is Base {}`)
	const cold = await p.compile(file)
	unlinkSync(p.cache(file, 'contract.mjs'))
	const warm = await p.compile(file)
	expect(warm.contents).toBe(cold.contents)
	expect([...warm.watchFiles].sort()).toEqual([p.path('Base.sol'), p.path(file)])
	expect((await book(warm)).read['title']!().functionName).toBe('title')
}, 60000)
it('the generated module is restored when its on-disk contents are out of date', async () => {
	const first = await p.compile(file)
	writeFileSync(p.cache(file, 'contract.mjs'), 'export const oldEdition = true')
	const result = await p.compile(file)
	expect(readFileSync(p.cache(file, 'contract.mjs'), 'utf8')).toBe(first.contents)
	expect(await p.consume(result)).not.toHaveProperty('oldEdition')
}, 60000)
it('editing a local dependency invalidates the prior inherited getter for the next build', async () => {
	p.write('Base.sol', `${header}contract Base { uint public qty; }`)
	p.write(file, `${header}import "./Base.sol"; contract Book is Base {}`)
	const before = await book(await p.compile(file))
	p.write('Base.sol', `${header}contract Base { uint public remaining; }`)
	const after = await book(await p.compile(file))
	expect(before.read['qty']!().functionName).toBe('qty')
	expect(after.read['remaining']!().functionName).toBe('remaining')
}, 60000)
it('repairing a malformed dependency permits a clean build without manual cache cleanup', async () => {
	p.write('Base.sol', `${header}contract Base {`)
	p.write(file, `${header}import "./Base.sol"; contract Book is Base {}`)
	const live = await p.start()
	const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		await expect(live.load(p.path(file))).rejects.toThrow('Compilation failed')
	} finally {
		quiet.mockRestore()
	}
	p.write('Base.sol', `${header}contract Base { bool public complete; }`)
	const result = await p.compile(file)
	expect((await book(result)).read['complete']!().functionName).toBe('complete')
	expect(result.watchFiles).toContain(p.path('Base.sol'))
}, 60000)
