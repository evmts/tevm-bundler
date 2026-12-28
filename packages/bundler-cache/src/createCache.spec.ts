import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedArtifacts } from '@tevm/compiler'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCache } from './createCache.js'
import type { Cache, FileAccessObject } from './types.js'

function fileAccess(): FileAccessObject {
	return {
		existsSync: vi.fn(existsSync),
		exists: vi.fn(async (path: string) => existsSync(path)),
		readFile: vi.fn((path: string, encoding: BufferEncoding) => readFile(path, encoding)),
		readFileSync: vi.fn((path: string, encoding: BufferEncoding) => readFileSync(path, encoding)),
		writeFileSync: vi.fn(writeFileSync),
		writeFile: vi.fn(writeFile),
		mkdirSync: vi.fn(mkdirSync),
		mkdir: vi.fn(mkdir),
		stat,
		statSync,
	}
}

describe('createCache', () => {
	const entry = 'test/Contract.sol'
	let root: string
	let dir: string
	let files: FileAccessObject
	let cache: Cache

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'tevm-create-cache-'))
		dir = join(root, '.tevm', entry)
		files = fileAccess()
		cache = createCache('.tevm', files, root)
	})

	afterEach(() => rmSync(root, { recursive: true, force: true }))

	describe.each([
		{ kind: 'Dts', name: 'contract.d.ts', content: 'export declare class Contract {}' },
		{ kind: 'Mjs', name: 'contract.mjs', content: 'export class Contract {}' },
	] as const)('$name', ({ kind, name, content }) => {
		it('checks for missing files without attempting to read them', async () => {
			const path = join(dir, name)
			expect(cache[`read${kind}Sync`](entry)).toBeUndefined()
			expect(await cache[`read${kind}`](entry)).toBeUndefined()
			expect(files.existsSync).toHaveBeenCalledWith(path)
			expect(files.exists).toHaveBeenCalledWith(path)
			expect(files.readFileSync).not.toHaveBeenCalled()
			expect(files.readFile).not.toHaveBeenCalled()
		})

		it('reads a synchronous write asynchronously', async () => {
			const path = join(dir, name)
			expect(cache[`write${kind}Sync`](entry, content)).toBe(path)
			expect(files.mkdirSync).toHaveBeenCalledWith(dir, { recursive: true })
			expect(files.writeFileSync).toHaveBeenCalledWith(path, content)
			expect(await cache[`read${kind}`](entry)).toBe(content)
			expect(files.exists).toHaveBeenCalledWith(path)
			expect(files.readFile).toHaveBeenCalledWith(path, 'utf8')
		})

		it('reads an asynchronous write synchronously', async () => {
			const path = join(dir, name)
			expect(await cache[`write${kind}`](entry, content)).toBe(path)
			expect(files.mkdir).toHaveBeenCalledWith(dir, { recursive: true })
			expect(files.writeFile).toHaveBeenCalledWith(path, content)
			expect(cache[`read${kind}Sync`](entry)).toBe(content)
			expect(files.existsSync).toHaveBeenCalledWith(path)
			expect(files.readFileSync).toHaveBeenCalledWith(path, 'utf8')
		})
	})

	it.each(['sync', 'async'])('shares %s artifacts only with matching compiler settings', async (mode) => {
		const result: ResolvedArtifacts = {
			artifacts: { Contract: { contractName: 'Contract', abi: [] } },
			modules: {},
		}
		const write = mode === 'sync' ? cache.writeArtifactsSync : cache.writeArtifacts
		expect(await write(entry, result, 'compiler-A')).toBe(join(dir, 'artifacts.json'))

		// A new instance must validate persisted metadata, not in-memory state.
		const reader = createCache('.tevm', files, root)
		expect(reader.readArtifactsSync(entry, 'compiler-A')).toStrictEqual(result)
		expect(await reader.readArtifacts(entry, 'compiler-A')).toStrictEqual(result)
		expect(reader.readArtifactsSync(entry, 'compiler-B')).toBeUndefined()
		expect(await reader.readArtifacts(entry, 'compiler-B')).toBeUndefined()
	})
})
