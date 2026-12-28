import { mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bunFileAccesObject as fs } from './index.js'

const open = vi.hoisted(() =>
	vi.fn<(path: string) => { exists: () => Promise<boolean>; text: () => Promise<string> }>(),
)
vi.mock('./bunFile.js', () => ({ file: open }))
let root: string
let path: string
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'bun-files-'))
	path = join(root, 'Résumé 1.sol')
	open.mockReset().mockImplementation((file) => ({
		exists: () =>
			access(file).then(
				() => true,
				() => false,
			),
		text: () => readFile(file, 'utf8'),
	}))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('a rejected existence request propagates as an error instead of reporting an absent file', async () => {
	const issue = new Error('handle offline')
	const text = vi.fn()
	open.mockReturnValueOnce({
		exists: async () => {
			throw issue
		},
		text,
	})
	await expect(fs.exists(path)).rejects.toBe(issue)
	expect(text).not.toHaveBeenCalled()
})
it('an async read opens the requested path without an extra existence round trip', async () => {
	const exists = vi.fn()
	open.mockReturnValueOnce({ exists, text: async () => 'source' })
	expect(await fs.readFile(path, 'utf8')).toBe('source')
	expect(open).toHaveBeenCalledExactlyOnceWith(path)
	expect(exists).not.toHaveBeenCalled()
})
it('native text decoding is used for the asynchronous path independently of the requested encoding', async () => {
	await fs.writeFile(path, 'café 🌷')
	expect(await fs.readFile(path, 'hex')).toBe('café 🌷')
	expect(fs.readFileSync(path, 'hex')).toBe(Buffer.from('café 🌷').toString('hex'))
})
it('a native file factory failure is visible even before obtaining an existence promise', () => {
	const issue = new Error('cannot construct handle')
	open.mockImplementationOnce(() => {
		throw issue
	})
	expect(() => fs.exists(path)).toThrow(issue)
})
it('reopening the same path uses the current handle for each operation', async () => {
	open
		.mockReturnValueOnce({ exists: async () => false, text: async () => 'old' })
		.mockReturnValueOnce({ exists: async () => true, text: async () => 'new' })
	expect(await fs.exists(path)).toBe(false)
	expect(await fs.readFile(path, 'utf8')).toBe('new')
	expect(open).toHaveBeenCalledTimes(2)
})
it('a synchronous writer publishes UTF-8 bytes to both metadata and native reads', async () => {
	fs.writeFileSync(path, 'π🟢')
	expect((await fs.stat(path)).size).toBe(6)
	expect(await fs.readFile(path, 'utf8')).toBe('π🟢')
})
it('asynchronous writes are visible immediately through the synchronous adapter', async () => {
	await fs.writeFile(path, 'a\r\nb\n')
	expect(fs.existsSync(path)).toBe(true)
	expect(fs.readFileSync(path, 'utf8')).toBe('a\r\nb\n')
	expect(open).not.toHaveBeenCalled()
})
it('truncation to an empty file preserves existence while dropping all previous bytes', async () => {
	await fs.writeFile(path, 'revision one')
	fs.writeFileSync(path, '')
	expect(await fs.exists(path)).toBe(true)
	expect((await fs.stat(path)).size).toBe(0)
	expect(await fs.readFile(path, 'utf8')).toBe('')
})
it('the async writer honors append mode rather than overwriting a prior cache line', async () => {
	fs.writeFileSync(path, 'first\n')
	await fs.writeFile(path, 'second\n', { flag: 'a' })
	expect(fs.readFileSync(path, 'utf8')).toBe('first\nsecond\n')
})
it('an exclusive write refuses to replace existing data', async () => {
	fs.writeFileSync(path, 'keep')
	await expect(fs.writeFile(path, 'other', { flag: 'wx' })).rejects.toMatchObject({ code: 'EEXIST' })
	expect(fs.readFileSync(path, 'utf8')).toBe('keep')
})
it('the async writer respects the start and length of a typed array view', async () => {
	const bytes = new Uint8Array([1, 65, 66, 67, 2])
	await fs.writeFile(path, bytes.subarray(1, 4))
	expect(await fs.readFile(path, 'utf8')).toBe('ABC')
	expect(fs.statSync(path).size).toBe(3)
})
it('existence reflects removal and subsequent recreation without stale state', async () => {
	fs.writeFileSync(path, 'first')
	expect(await fs.exists(path)).toBe(true)
	unlinkSync(path)
	expect(await fs.exists(path)).toBe(false)
	await fs.writeFile(path, 'second')
	expect(await fs.readFile(path, 'utf8')).toBe('second')
})
it('the recursive synchronous directory creator reports the first missing component', () => {
	const dir = join(root, 'generated', 'v1')
	expect(fs.mkdirSync(dir, { recursive: true })).toBe(join(root, 'generated'))
	expect(fs.statSync(dir).isDirectory()).toBe(true)
	expect(fs.mkdirSync(dir, { recursive: true })).toBeUndefined()
})
it('an async directory tree can be extended by a synchronous caller', async () => {
	const nested = join(root, 'cache', 'v1')
	await fs.mkdir(nested, { recursive: true })
	fs.mkdirSync(join(nested, 'code'))
	expect((await fs.stat(join(nested, 'code'))).isDirectory()).toBe(true)
})
it('nonrecursive directory creation reports a missing parent without creating it', async () => {
	await expect(fs.mkdir(join(root, 'missing', 'leaf'))).rejects.toMatchObject({ code: 'ENOENT' })
	expect(fs.existsSync(join(root, 'missing'))).toBe(false)
})
it('file stats distinguish a regular file and its containing directory across both adapters', async () => {
	fs.writeFileSync(path, 'data')
	expect((await fs.stat(path)).isFile()).toBe(true)
	expect(fs.statSync(root).isDirectory()).toBe(true)
	expect((await fs.stat(root)).isFile()).toBe(false)
})
it('a failed read does not prevent a later successful write and read at the same path', async () => {
	await expect(fs.readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
	await fs.writeFile(path, 'fixed')
	expect(await fs.readFile(path, 'utf8')).toBe('fixed')
})
it('a failed synchronous write never creates implicit parent directories', () => {
	const nested = join(root, 'preview', 'page.sol')
	expect(() => fs.writeFileSync(nested, 'text')).toThrow()
	expect(fs.existsSync(join(root, 'preview'))).toBe(false)
})
it('a pending read on one handle cannot capture the result of a second handle', async () => {
	let finish!: (s: string) => void
	const pending = new Promise<string>((done) => {
		finish = done
	})
	open.mockReturnValueOnce({ text: () => pending, exists: async () => true })
	const slow = fs.readFile(path, 'utf8')
	const second = join(root, 'other.sol')
	fs.writeFileSync(second, 'fast')
	expect(await fs.readFile(second, 'utf8')).toBe('fast')
	finish('slow')
	expect(await slow).toBe('slow')
})
it('a missing metadata lookup rejects while the independent existence operation returns false', async () => {
	await expect(fs.stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
	expect(await fs.exists(path)).toBe(false)
})
