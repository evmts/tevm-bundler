import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCache } from './createCache.js'
import type { FileAccessObject } from './types.js'

const fs = {
	existsSync,
	exists: async (path: string) => existsSync(path),
	mkdirSync,
	mkdir,
	readFileSync,
	readFile,
	statSync,
	stat,
	writeFileSync,
	writeFile,
} as unknown as FileAccessObject

const source = 'contract Token {}'

describe('a cache copied together with its project', () => {
	let root: string
	let original: string
	let copy: string

	const artifactsFor = (entry: string) =>
		({
			artifacts: { Token: { abi: [] } },
			modules: { [entry]: { rawCode: source } },
			solcInput: { sources: { [entry]: { content: source } } },
		}) as any

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'tevm-relocated-'))
		original = join(root, 'original')
		copy = join(root, 'copy')
		mkdirSync(original)
		const entry = join(original, 'Token.sol')
		writeFileSync(entry, source)
		createCache('.tevm', fs, original).writeArtifactsSync(entry, artifactsFor(entry), 'fingerprint')
		cpSync(original, copy, { recursive: true, preserveTimestamps: true })
	})

	afterEach(() => {
		rmSync(root, { recursive: true, force: true })
	})

	it('hits in the original directory, sync and async', async () => {
		const cache = createCache('.tevm', fs, original)
		const entry = join(original, 'Token.sol')
		expect(cache.readArtifactsSync(entry, 'fingerprint')).toEqual(artifactsFor(entry))
		expect(await cache.readArtifacts(entry, 'fingerprint')).toEqual(artifactsFor(entry))
	})

	it('misses in the copy while the original still exists, sync and async', async () => {
		const cache = createCache('.tevm', fs, copy)
		const entry = join(copy, 'Token.sol')
		writeFileSync(entry, 'contract Token { uint256 public edited; }')
		expect(cache.readArtifactsSync(entry, 'fingerprint')).toBeUndefined()
		expect(await cache.readArtifacts(entry, 'fingerprint')).toBeUndefined()
	})

	it('misses without throwing after the original is gone, sync and async', async () => {
		rmSync(original, { recursive: true })
		const cache = createCache('.tevm', fs, copy)
		const entry = join(copy, 'Token.sol')
		expect(cache.readArtifactsSync(entry, 'fingerprint')).toBeUndefined()
		expect(await cache.readArtifacts(entry, 'fingerprint')).toBeUndefined()
	})
})
