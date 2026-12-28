import * as fs from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { disk, fixture, replace, timestamp } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

const warm = (fp = 'opt') => {
	const value = w.build()
	w.cache.writeArtifactsSync(w.entry, value, fp)
	return value
}
const misses = async () => expect(await w.both()).toEqual([undefined, undefined])
const observeReads = () => {
	const seen: string[] = []
	const read = (path: string, encoding: BufferEncoding) => {
		seen.push(path)
		return fs.readFileSync(path, encoding)
	}
	const cache = w.open({ ...disk, readFileSync: read, readFile: async (path, encoding) => read(path, encoding) })
	return { cache, seen }
}

it('an unconfigured reader can reuse a named build', async () => {
	const value = warm()
	expect(await w.both()).toStrictEqual([value, value])
})

it('an explicit fingerprint cannot reuse an unlabelled build', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	expect(await w.both(w.entry, 'opt')).toEqual([undefined, undefined])
})

it('an empty fingerprint is distinct from an omitted fingerprint', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	expect(await w.both(w.entry, '')).toEqual([undefined, undefined])
	const value = warm('')
	expect(await w.both(w.entry, '')).toStrictEqual([value, value])
})

it('a new configuration supersedes the previous one without keeping an obsolete value', async () => {
	warm('debug')
	const next = w.build('Optimized')
	await w.cache.writeArtifacts(w.entry, next, 'release')
	expect(await w.both(w.entry, 'debug')).toEqual([undefined, undefined])
	expect(await w.both(w.entry, 'release')).toEqual([next, next])
})

it('configuration mismatch short-circuits before source inspection', async () => {
	warm()
	const cache = w.open({
		...disk,
		statSync: () => {
			throw new Error('stat')
		},
		stat: async () => {
			throw new Error('stat')
		},
	})
	expect(cache.readArtifactsSync(w.entry, 'new')).toBeUndefined()
	expect(await cache.readArtifacts(w.entry, 'new')).toBeUndefined()
})

it('missing cache version prevents loading any source bytes', async () => {
	warm()
	w.patch({ version: undefined })
	const { cache, seen } = observeReads()
	expect(cache.readArtifactsSync(w.entry)).toBeUndefined()
	expect(await cache.readArtifacts(w.entry)).toBeUndefined()
	expect(seen).toEqual([w.metadata, w.metadata])
})

it('missing dependency metadata causes a clean miss', async () => {
	warm()
	w.patch({ files: undefined })
	await misses()
})

it('a non-object file map is rejected even when project ownership matches', async () => {
	const id = 'contracts/Box.sol'
	w.cache.writeArtifactsSync(id, w.build())
	w.patch({ files: 'unavailable' })
	expect(await w.both(id)).toEqual([undefined, undefined])
})

it('an absolute entry cannot rely on a matching project marker alone', async () => {
	warm()
	const files = w.info().files
	delete files[w.entry]
	w.patch({ files, projectRoot: w.root })
	await misses()
})

it('metadata for an absent source record cannot validate an import', async () => {
	warm()
	w.patch({ files: { ...w.info().files, [w.dep]: null } })
	await misses()
})

it('a dependency with incomplete file statistics cannot count as unchanged', async () => {
	warm()
	w.patch({ files: { ...w.info().files, [w.dep]: { mtimeMs: timestamp * 1000 } } })
	await misses()
})

it('an absolute module with no recorded compiler inputs is never a hit', async () => {
	w.cache.writeArtifactsSync(w.entry, { modules: {}, artifacts: {} })
	await misses()
})

it('an unchanged relative entry can reuse a build with no source map', async () => {
	const data = { modules: {}, artifacts: {} }
	await w.cache.writeArtifacts('virtual/Box.sol', data)
	expect(await w.both('virtual/Box.sol')).toEqual([data, data])
})

it("changing only the transitive dependency's mtime invalidates both readers", async () => {
	warm()
	fs.utimesSync(w.leaf, timestamp + 1, timestamp + 1)
	await misses()
})

it('a same-timestamp size change is detected even without raw source text', async () => {
	const data = w.build()
	data.modules[w.dep]!.rawCode = null
	w.cache.writeArtifactsSync(w.entry, data)
	replace(w.dep, 'contract LongerBase {}')
	await misses()
})

it('a same-size entry edit with a pinned mtime invalidates the entire compilation', async () => {
	warm()
	const original = fs.readFileSync(w.entry, 'utf8')
	replace(w.entry, original.replace('Box', 'Bag'))
	expect(fs.statSync(w.entry).mtimeMs).toBe(w.info().files[w.entry]?.mtimeMs)
	expect(fs.statSync(w.entry).size).toBe(w.info().files[w.entry]?.size)
	await misses()
})

it('changing only the last import while preserving both stat fields causes a miss', async () => {
	warm()
	replace(w.leaf, '// café\ncontract Other {}\n')
	expect(fs.statSync(w.leaf).size).toBe(w.info().files[w.leaf]?.size)
	await misses()
})

it('restoring original source bytes and timestamps makes a prior build reusable', async () => {
	const value = warm()
	const text = fs.readFileSync(w.dep, 'utf8')
	replace(w.dep, 'contract Changed {}')
	await misses()
	replace(w.dep, text)
	expect(await w.both()).toEqual([value, value])
})

it('an unrelated source edit leaves a valid entry usable', async () => {
	const value = warm()
	replace(join(w.root, 'Extra.sol'), 'contract Extra {}')
	expect(await w.both()).toEqual([value, value])
})

it('a dependency deleted after publishing invalidates the entry even when the entry stays intact', async () => {
	warm()
	fs.unlinkSync(w.leaf)
	await misses()
})

it('a removed entry file invalidates its own cached compilation', async () => {
	warm()
	fs.unlinkSync(w.entry)
	await misses()
})

it('a reader skips file contents for a legacy stat-only import while checking other sources', async () => {
	const value = warm()
	const files = w.info().files
	delete files[w.dep]!.contentHash
	w.patch({ files })
	const { cache, seen } = observeReads()
	expect(cache.readArtifactsSync(w.entry)).toEqual(value)
	expect(await cache.readArtifacts(w.entry)).toEqual(value)
	expect(seen).not.toContain(w.dep)
	expect(seen.filter((p) => p === w.leaf)).toHaveLength(2)
})

it('a source-size mismatch avoids reading that source or the artifact payload', async () => {
	warm()
	replace(w.dep, 'x')
	const { cache, seen } = observeReads()
	expect(cache.readArtifactsSync(w.entry)).toBeUndefined()
	expect(await cache.readArtifacts(w.entry)).toBeUndefined()
	expect(seen).not.toContain(w.dep)
	expect(seen).not.toContain(w.artifact)
})

it('an artifact without a publication marker cannot be reused', async () => {
	warm()
	w.patch({ artifactsHash: undefined })
	await misses()
})

it('unmatched but valid artifact JSON is a miss rather than a parsed hit', async () => {
	warm()
	fs.writeFileSync(w.artifact, JSON.stringify(w.build('Other build')))
	await misses()
})

it('a truncated artifact fails validation before JSON decoding', async () => {
	warm()
	fs.writeFileSync(w.artifact, '{"artifacts":')
	await misses()
})

it('incomplete metadata is surfaced as a syntax error on both paths', async () => {
	warm()
	fs.writeFileSync(w.metadata, '{')
	expect(() => w.cache.readArtifactsSync(w.entry)).toThrow(SyntaxError)
	await expect(w.cache.readArtifacts(w.entry)).rejects.toBeInstanceOf(SyntaxError)
})

it('a cache miss never repairs or overwrites the invalid pair during a read', async () => {
	warm()
	w.patch({ version: 'old' })
	const before = [w.metadata, w.artifact].map((p) => fs.readFileSync(p, 'utf8'))
	await misses()
	expect([w.metadata, w.artifact].map((p) => fs.readFileSync(p, 'utf8'))).toEqual(before)
})

it('a fresh reader observes a filesystem change after a previous hit', async () => {
	const value = warm()
	const reader = w.open()
	expect(await reader.readArtifacts(w.entry)).toEqual(value)
	replace(w.entry, 'contract Changed {}')
	expect(reader.readArtifactsSync(w.entry)).toBeUndefined()
})

it('a bad configuration lookup leaves the matching entry available', async () => {
	const value = warm()
	expect(await w.cache.readArtifacts(w.entry, 'other')).toBeUndefined()
	expect(w.cache.readArtifactsSync(w.entry, 'opt')).toStrictEqual(value)
})
