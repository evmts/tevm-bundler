import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCache } from './createCache.js'
import { getMetadataPath } from './getMetadataPath.js'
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

	it.each(['sync', 'async'])('binds bare package artifacts to the original project (%s write)', async (mode) => {
		const id = 'pkg/Token.sol'
		const pkg = join(original, 'node_modules', 'pkg')
		const entry = join(pkg, 'Token.sol')
		mkdirSync(pkg, { recursive: true })
		writeFileSync(entry, source)
		const cache = createCache('.tevm', fs, original)
		const artifacts = artifactsFor(entry)
		if (mode === 'sync') cache.writeArtifactsSync(id, artifacts, 'fingerprint')
		else await cache.writeArtifacts(id, artifacts, 'fingerprint')

		// Bare package entries need to stay warm for both readers in the writing project.
		expect(cache.readArtifactsSync(id, 'fingerprint')).toEqual(artifacts)
		expect(await cache.readArtifacts(id, 'fingerprint')).toEqual(artifacts)

		cpSync(original, copy, { recursive: true, preserveTimestamps: true })
		writeFileSync(join(copy, 'node_modules', id), 'contract Token { uint256 public edited; }')
		const relocated = createCache('.tevm', fs, copy)
		expect(relocated.readArtifactsSync(id, 'fingerprint')).toBeUndefined()
		expect(await relocated.readArtifacts(id, 'fingerprint')).toBeUndefined()

		// Before the project was recorded this metadata could validate the original files.
		const metadataPath = getMetadataPath(id, original, '.tevm').path
		const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
		delete metadata.projectRoot
		writeFileSync(metadataPath, JSON.stringify(metadata))
		expect(cache.readArtifactsSync(id, 'fingerprint')).toBeUndefined()
		expect(await cache.readArtifacts(id, 'fingerprint')).toBeUndefined()
	})
})
