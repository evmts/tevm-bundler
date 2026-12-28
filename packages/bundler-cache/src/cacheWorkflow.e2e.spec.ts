import * as fs from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { createCache } from './index.js'
import { disk, fixture, replace } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

it('cold compile, reopen, edit an import and regenerate all consumer files', async () => {
	let builds = 0
	const resolve = async () => {
		const cache = createCache('.tevm', disk, w.root)
		const existing = await cache.readArtifacts(w.entry, 'release')
		if (existing) return existing
		const compiled = w.build(`revision ${++builds}`)
		await cache.writeArtifacts(w.entry, compiled, 'release')
		cache.writeDtsSync(w.entry, `// types ${builds}`)
		await cache.writeMjs(w.entry, `// module ${builds}`)
		return compiled
	}
	const initial = await resolve()
	expect(await resolve()).toEqual(initial)
	expect(builds).toBe(1)
	replace(w.leaf, '// café\ncontract Other {}\n')
	const next = await resolve()
	expect(next.modules[w.leaf]?.rawCode).toContain('Other')
	expect(w.open().readArtifactsSync(w.entry, 'release')).toEqual(next)
	expect(w.open().readDtsSync(w.entry)).toBe('// types 2')
	expect(await w.open().readMjs(w.entry)).toBe('// module 2')
	expect(builds).toBe(2)
})

it('one shared import invalidates exactly its consuming entries after reopening', async () => {
	const third = join(w.root, 'Independent.sol')
	replace(third, 'contract Independent {}')
	const independent = w.build('standalone', [third])
	await Promise.all([
		w.cache.writeArtifacts(w.entry, w.build()),
		w.cache.writeArtifacts(w.dep, w.build('base', [w.dep, w.leaf])),
		w.cache.writeArtifacts(third, independent),
	])
	for (const id of [w.entry, w.dep, third]) expect(w.open().readArtifactsSync(id)).toBeDefined()
	replace(w.leaf, 'contract Value { uint sum; }')
	for (const id of [w.entry, w.dep]) expect(await w.both(id)).toEqual([undefined, undefined])
	expect(await w.both(third)).toEqual([independent, independent])
})

it('a rebuilt entry drops a removed dependency while its sibling keeps tracking it', async () => {
	await w.cache.writeArtifacts(w.entry, w.build())
	w.cache.writeArtifactsSync(w.dep, w.build('base', [w.dep, w.leaf]))
	replace(w.entry, 'contract Box {}')
	const solo = w.build('solo', [w.entry])
	w.open().writeArtifactsSync(w.entry, solo)
	fs.unlinkSync(w.leaf)
	expect(await w.open().readArtifacts(w.entry)).toEqual(solo)
	expect(w.open().readArtifactsSync(w.dep)).toBeUndefined()
})

it('two projects using the same absolute cache root can rebuild independently', async () => {
	const shared = join(w.root, 'shared')
	const a = join(w.root, 'one'),
		b = join(w.root, 'two')
	const id = 'contracts/Box.sol'
	const published: string[] = []
	for (const project of [a, b]) {
		fs.mkdirSync(join(project, 'contracts'), { recursive: true })
		const file = join(project, id)
		replace(file, 'contract Box {}')
		const cache = createCache(shared, disk, project)
		const compiled = w.build(project, [file])
		published.push(await cache.writeArtifacts(id, compiled))
		cache.writeMjsSync(id, project)
	}
	expect(new Set(published).size).toBe(2)
	replace(join(a, id), 'contract Changed {}')
	expect(await createCache(shared, disk, a).readArtifacts(id)).toBeUndefined()
	const reader = createCache(shared, disk, b)
	expect(reader.readArtifactsSync(id)?.artifacts['Box']?.userdoc.notice).toBe(b)
	expect(await reader.readMjs(id)).toBe(b)
})

it('rebuild a partial cold cache after metadata was not published', async () => {
	const client = w.open({
		...disk,
		rename: async (from, to) => {
			if (String(to) === w.metadata) throw new Error('interrupted')
			await fs.promises.rename(from, to)
		},
	})
	await expect(client.writeArtifacts(w.entry, w.build('staged'))).rejects.toThrow('interrupted')
	expect(fs.existsSync(w.artifact)).toBe(true)
	expect(w.open().readArtifactsSync(w.entry)).toBeUndefined()
	const completed = w.build('retry')
	w.open().writeArtifactsSync(w.entry, completed)
	expect(await w.open().readArtifacts(w.entry)).toEqual(completed)
})

it('restore a deleted import and publish a newer compiler configuration', async () => {
	const previous = w.build()
	w.cache.writeArtifactsSync(w.entry, previous, 'debug')
	fs.unlinkSync(w.dep)
	expect(await w.open().readArtifacts(w.entry, 'debug')).toBeUndefined()
	replace(w.dep, 'contract Replacement {}')
	const data = w.build('replacement')
	await w.open().writeArtifacts(w.entry, data, 'release')
	expect(w.open().readArtifactsSync(w.entry, 'debug')).toBeUndefined()
	expect(await w.open().readArtifacts(w.entry, 'release')).toEqual(data)
})

it('a relative package identifier tracks its resolved source through a dependency upgrade', async () => {
	const packageRoot = join(w.root, 'node_modules', 'demo')
	fs.mkdirSync(packageRoot, { recursive: true })
	const file = join(packageRoot, 'Box.sol')
	replace(file, 'contract Box {}')
	const id = 'demo/Box.sol'
	const before = w.build('original', [file])
	w.cache.writeArtifactsSync(id, before)
	expect(await w.open().readArtifacts(id)).toEqual(before)
	replace(file, 'contract Bag {}')
	expect(w.open().readArtifactsSync(id)).toBeUndefined()
	const after = w.build('upgrade', [file])
	await w.open().writeArtifacts(id, after)
	expect(w.open().readArtifactsSync(id)).toEqual(after)
})

it('a reader can migrate a stat-only dependency to content-aware validation on rebuild', async () => {
	const legacy = w.build()
	legacy.modules[w.leaf]!.rawCode = null
	w.cache.writeArtifactsSync(w.entry, legacy)
	expect(await w.open().readArtifacts(w.entry)).toEqual(legacy)
	replace(w.leaf, 'contract Current {}', 1700000030)
	expect(w.open().readArtifactsSync(w.entry)).toBeUndefined()
	await w.open().writeArtifacts(w.entry, w.build('current'))
	replace(w.leaf, 'contract Updated {}', 1700000030)
	expect(await w.both()).toEqual([undefined, undefined])
})
