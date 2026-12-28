import { mkdtempDisposableSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { requirejsFileAccessObject as fs } from './index.js'

let dir: ReturnType<typeof mkdtempDisposableSync>
let file: string
beforeEach(() => {
	dir = mkdtempDisposableSync(join(tmpdir(), 'tevm-amd-fs-'))
	file = join(dir.path, 'Counter.sol')
})
afterEach(() => dir[Symbol.dispose]())
const exists = async (path: string, expected: boolean) => {
	expect(fs.existsSync(path)).toBe(expected)
	expect(await fs.exists(path)).toBe(expected)
}
const text = async (expected: string, encoding: BufferEncoding = 'utf8') => {
	expect(fs.readFileSync(file, encoding)).toBe(expected)
	expect(await fs.readFile(file, encoding)).toBe(expected)
}

it('existence follows creation and deletion in the same loader session', async () => {
	await exists(file, false)
	fs.writeFileSync(file, 'source')
	await exists(file, true)
	rmSync(file)
	await exists(file, false)
})
it('an empty file counts as an existing candidate', async () => {
	writeFileSync(file, '')
	await exists(file, true)
	await text('')
})
it('directory probes distinguish existing roots from absent children', async () => {
	await exists(dir.path, true)
	await exists(join(dir.path, 'absent'), false)
})
it('a non-directory path component produces a negative probe', async () => {
	writeFileSync(file, 'source')
	await exists(join(file, 'entry'), false)
})
it('a rename transfers visibility between module paths', async () => {
	const next = `${file}.js`
	writeFileSync(file, 'source')
	renameSync(file, next)
	await exists(file, false)
	await exists(next, true)
})
it('synchronous text writes produce exact UTF-8 bytes', () => {
	fs.writeFileSync(file, 'π🌱')
	expect([...readFileSync(file)]).toEqual([207, 128, 240, 159, 140, 177])
})
it('a shorter synchronous rewrite truncates bytes from an async write', async () => {
	await fs.writeFile(file, 'previous version')
	fs.writeFileSync(file, 'new')
	await text('new')
})
it('writing empty content asynchronously clears a sync-generated module', async () => {
	fs.writeFileSync(file, 'obsolete')
	await fs.writeFile(file, '')
	expect(fs.statSync(file).size).toBe(0)
	await text('')
})
it('async writes honor append mode when composing a module', async () => {
	fs.writeFileSync(file, 'contract ')
	await fs.writeFile(file, 'C {}', { flag: 'a' })
	await text('contract C {}')
})
it('exclusive writes preserve an existing source', async () => {
	fs.writeFileSync(file, 'original')
	await expect(fs.writeFile(file, 'new', { flag: 'wx' })).rejects.toMatchObject({ code: 'EEXIST' })
	await text('original')
})
it('async byte-view writes respect the slice offset and length', async () => {
	await fs.writeFile(file, new Uint8Array([1, 0, 255, 2]).subarray(1, 3))
	expect([...readFileSync(file)]).toEqual([0, 255])
})
it('async text writes honor the requested source encoding', async () => {
	await fs.writeFile(file, 'AΩ', 'utf16le')
	expect([...readFileSync(file)]).toEqual([65, 0, 169, 3])
	await text('AΩ', 'utf16le')
})
it('file reads preserve the BOM, line endings and embedded nulls', async () => {
	const input = '\uFEFF// α\r\n\0\n'
	writeFileSync(file, input)
	await text(input)
})
it('binary payloads can be requested as base64 without prior UTF-8 decoding', async () => {
	writeFileSync(file, Buffer.from([255, 0, 128]))
	await text('/wCA', 'base64')
})
it('readers consistently decode incomplete UTF-8 at end of file', async () => {
	writeFileSync(file, Buffer.from([65, 226, 130]))
	await text('A\uFFFD')
})
it('a replacement at the same path is visible without retaining the old handle', async () => {
	writeFileSync(file, 'old')
	await text('old')
	writeFileSync(`${file}.new`, 'new')
	renameSync(`${file}.new`, file)
	await text('new')
})
it('missing reads convey the requested path and file error in both APIs', async () => {
	const missing = { code: 'ENOENT', path: file }
	await expect(fs.readFile(file, 'utf8')).rejects.toMatchObject(missing)
	expect(() => fs.readFileSync(file, 'utf8')).toThrow(expect.objectContaining(missing))
})
it('concurrent read failures do not prevent retrieval of an existing sibling', async () => {
	writeFileSync(file, 'source')
	const results = await Promise.allSettled([fs.readFile(file, 'utf8'), fs.readFile(`${file}.js`, 'utf8')])
	expect(results[0]).toEqual({ status: 'fulfilled', value: 'source' })
	expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'ENOENT' } })
})
it('writes do not implicitly create missing parent directories', async () => {
	const child = join(file, 'nested')
	await expect(fs.writeFile(child, 'source')).rejects.toMatchObject({ code: 'ENOENT' })
	expect(() => fs.writeFileSync(child, 'source')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
	await exists(file, false)
})
it('parallel module writes do not mix names or data', async () => {
	const sources = ['界', 'A', '🚀', '']
	await Promise.all(sources.map((value, i) => fs.writeFile(file + i, value)))
	expect(sources.map((_, i) => fs.readFileSync(file + i, 'utf8'))).toEqual(sources)
})
it('readers preserve a source spanning multiple filesystem chunks', async () => {
	const large = '// 1234567🌐\n'.repeat(50000)
	fs.writeFileSync(file, large)
	await text(large)
})
it('file metadata measures bytes independently of JavaScript string length', async () => {
	writeFileSync(file, 'α🌱')
	for (const info of [fs.statSync(file), await fs.stat(file)]) {
		expect(info.size).toBe(6)
		expect(info.isFile()).toBe(true)
		expect(info.isDirectory()).toBe(false)
	}
})
it('stat snapshots keep their size after a later rewrite', async () => {
	fs.writeFileSync(file, 'a')
	const before = await fs.stat(file)
	fs.writeFileSync(file, 'abcd')
	expect(before.size).toBe(1)
	expect(fs.statSync(file).size).toBe(4)
})
it('stat exposes directory metadata separately from regular files', async () => {
	for (const info of [fs.statSync(dir.path), await fs.stat(dir.path)]) {
		expect(info.isDirectory()).toBe(true)
		expect(info.isFile()).toBe(false)
	}
})
it('stat reports a missing path instead of fabricating an empty file', async () => {
	await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT', path: file })
	expect(() => fs.statSync(file)).toThrow(expect.objectContaining({ code: 'ENOENT', path: file }))
})
it('optional sync stat lookup can explicitly suppress a missing-file error', () => {
	expect(fs.statSync(file, { throwIfNoEntry: false })).toBeUndefined()
})
it('bigint stat options preserve precision for timestamps and sizes', async () => {
	writeFileSync(file, 'abc')
	const a = fs.statSync(file, { bigint: true })
	const b = await fs.stat(file, { bigint: true })
	expect(a.size).toBe(3n)
	expect(b.size).toBe(3n)
	expect(a.mtimeNs).toBeTypeOf('bigint')
	expect(b.mtimeNs).toBe(a.mtimeNs)
})
it('recursive synchronous mkdir returns the first newly created ancestor', async () => {
	const nested = join(file, 'cache', 'child')
	expect(fs.mkdirSync(nested, { recursive: true })).toBe(file)
	expect((await fs.stat(nested)).isDirectory()).toBe(true)
})
it('async recursive creation below an existing directory reports only the new subtree', async () => {
	fs.mkdirSync(file)
	const child = join(file, 'new')
	expect(await fs.mkdir(join(child, 'contracts'), { recursive: true })).toBe(child)
	expect(fs.statSync(join(child, 'contracts')).isDirectory()).toBe(true)
})
it('recursive mkdir is idempotent across both APIs', async () => {
	await fs.mkdir(file)
	expect(fs.mkdirSync(file, { recursive: true })).toBeUndefined()
	expect(await fs.mkdir(file, { recursive: true })).toBeUndefined()
})
it('nonrecursive mkdir requires a preexisting parent', async () => {
	const nested = join(file, 'new')
	expect(() => fs.mkdirSync(nested)).toThrow(expect.objectContaining({ code: 'ENOENT' }))
	await expect(fs.mkdir(nested)).rejects.toMatchObject({ code: 'ENOENT' })
	await exists(file, false)
})
it('nonrecursive directory creation reports an existing directory', async () => {
	fs.mkdirSync(file)
	expect(() => fs.mkdirSync(file)).toThrow(expect.objectContaining({ code: 'EEXIST' }))
	await expect(fs.mkdir(file)).rejects.toMatchObject({ code: 'EEXIST' })
})
it('recursive directory setup cannot overwrite a regular file', async () => {
	fs.writeFileSync(file, 'module')
	await expect(fs.mkdir(file, { recursive: true })).rejects.toMatchObject({ code: 'EEXIST' })
	expect(() => fs.mkdirSync(file, { recursive: true })).toThrow(expect.objectContaining({ code: 'EEXIST' }))
	await text('module')
})
it('concurrent recursive creation converges on one shared directory', async () => {
	const results = await Promise.all([fs.mkdir(file, { recursive: true }), fs.mkdir(file, { recursive: true })])
	expect(results.filter((x) => x !== undefined)).toEqual([file])
	expect(fs.statSync(file).isDirectory()).toBe(true)
})
it('sibling directories with identical module basenames remain independent', async () => {
	const a = join(dir.path, 'A'),
		b = join(dir.path, 'B')
	await Promise.all([fs.mkdir(a), fs.mkdir(b)])
	fs.writeFileSync(join(a, 'C.sol'), 'A')
	await fs.writeFile(join(b, 'C.sol'), 'B')
	expect(await fs.readFile(join(a, 'C.sol'), 'utf8')).toBe('A')
	expect(fs.readFileSync(join(b, 'C.sol'), 'utf8')).toBe('B')
})
