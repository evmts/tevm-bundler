import type { ResolvedArtifacts } from '@tevm/compiler'
import { defaultConfig } from '@tevm/config'
import { expect, it } from 'vitest'
import { readCache } from './readCache.js'
import { readCacheSync } from './readCacheSync.js'
import { compiled, logger, probe, snapshot } from './testing-utils.probe.js'
import { writeCache } from './writeCache.js'
import { writeCacheSync } from './writeCacheSync.js'

const path = '/project/Items.sol'
const asts: NonNullable<ResolvedArtifacts['asts']> = {
	[path]: { nodeType: 'SourceUnit', id: 1, src: '0:0:0', absolutePath: path, exportedSymbols: {}, nodes: [] },
}
const fp = 'selection:bytecode'
const check = async (value: ResolvedArtifacts, hit: boolean, ast = false, bytes = true) => {
	const cache = probe(value)
	const log = logger()
	const expected = hit ? value : undefined
	expect(readCacheSync(log, cache, path, ast, bytes, fp, defaultConfig)).toBe(expected)
	expect(await readCache(log, cache, path, ast, bytes, fp, defaultConfig)).toBe(expected)
	expect(log.error).not.toHaveBeenCalled()
}
it('a later deployable contract satisfies a multi-artifact bytecode request', () =>
	check(snapshot({}, { bytecode: { object: '60' } }), true))
it('accepts deployed code when creation metadata contains only a source map', () =>
	check(snapshot({ bytecode: { sourceMap: '0:2:0' }, deployedBytecode: { object: '80' } }), true))
it('a legacy creation string alone is sufficient', () => check(snapshot({ bytecode: '0x61' }), true))
it('an empty legacy creation string cannot mask valid deployed code', () =>
	check(snapshot({ bytecode: '', deployedBytecode: '0x12' }), true))
it('an abstract artifact can advertise empty deployed object output alone', () =>
	check(snapshot({ deployedBytecode: { object: '' } }), true))
it('a non-string bytecode object member is not compiler output', () =>
	check(snapshot({ bytecode: { object: 17 } }), false))
it('zero artifacts cannot fulfill a bytecode request', () => check(snapshot(), false))
it('an empty AST table invalidates even a complete bytecode hit', () =>
	check({ ...compiled(), asts: {} }, false, true, true))
it('a nonempty AST table cannot substitute for missing bytecode', () =>
	check({ ...snapshot({}), asts }, false, true, true))
it('simultaneous AST and bytecode hits preserve the entire record', () =>
	check({ ...compiled(), asts }, true, true, true))
const stale = () => ({
	...compiled(),
	modules: { [path]: { id: path, rawCode: null, code: null, importedIds: ['/project/Other.sol'] } },
})
it('dependency staleness invalidates a hit even without extra output requirements', () =>
	check(stale(), false, false, false))
it('legacy readers without resolution config skip the graph check', async () => {
	const value = stale()
	const cache = probe(value)
	expect(readCacheSync(logger(), cache, path, false, true, fp)).toBe(value)
	expect(await readCache(logger(), cache, path, false, true, fp)).toBe(value)
})
it('both readers forward the opaque compiler selection to their own backend', async () => {
	const cache = probe()
	readCacheSync(logger(), cache, path, false, false, fp)
	await readCache(logger(), cache, path, false, false, fp)
	expect(cache.readArtifacts.mock.calls).toEqual([[path, fp]])
	expect(cache.readArtifactsSync.mock.calls).toEqual([[path, fp]])
})
it('a backend exception remains local to that lookup', async () => {
	const value = compiled()
	const cache = probe(value)
	const log = logger()
	cache.readArtifacts.mockRejectedValueOnce(new Error('temporary'))
	expect(await readCache(log, cache, path, false, true, fp)).toBeUndefined()
	expect(await readCache(log, cache, path, false, true, fp)).toBe(value)
	expect(log.error.mock.calls[0]?.[0]).toContain(path)
	expect(log.error.mock.calls[1]?.[0]).toMatchObject({ message: 'temporary' })
})
it('a read miss never consults generated code as a substitute for artifacts', async () => {
	const cache = probe()
	cache.readDts.mockResolvedValue('old')
	cache.readMjs.mockResolvedValue('old')
	expect(await readCache(logger(), cache, path, false, false, fp)).toBeUndefined()
	expect(cache.readDts).not.toHaveBeenCalled()
	expect(cache.readMjs).not.toHaveBeenCalled()
})
it('the fingerprint goes to artifact persistence only', async () => {
	const cache = probe()
	const value = compiled()
	await writeCache(logger(), cache, value, 'module', path, 'mjs', true, fp)
	expect(cache.writeArtifacts.mock.calls).toEqual([[path, value, fp]])
	expect(cache.writeMjs.mock.calls).toEqual([[path, 'module']])
	expect(cache.writeDts).not.toHaveBeenCalled()
})
it('synchronous declaration persistence shares the artifact id and fingerprint', () => {
	const cache = probe()
	const value = compiled()
	writeCacheSync(logger(), cache, value, 'declaration', path, 'dts', true, fp)
	expect(cache.writeArtifactsSync.mock.calls).toEqual([[path, value, fp]])
	expect(cache.writeDtsSync.mock.calls).toEqual([[path, 'declaration']])
	expect(cache.writeMjsSync).not.toHaveBeenCalled()
})
it('diagnostic-only declarations can be stored without replacing artifacts', async () => {
	const cache = probe()
	await writeCache(logger(), cache, snapshot(), '// no contracts', path, 'dts', false, fp)
	expect(cache.writeDts).toHaveBeenCalledWith(path, '// no contracts')
	expect(cache.writeArtifacts).not.toHaveBeenCalled()
})
it('a failed artifact promise still admits the independent module write', async () => {
	const cache = probe()
	const failure = new Error('artifact unavailable')
	cache.writeArtifacts.mockRejectedValue(failure)
	await expect(writeCache(logger(), cache, compiled(), 'code', path, 'mjs', true, fp)).rejects.toBe(failure)
	expect(cache.writeMjs).toHaveBeenCalledWith(path, 'code')
})
it('a failed generated-file write rejects after the artifact write is started', async () => {
	const cache = probe()
	const failure = new Error('declaration unavailable')
	cache.writeDts.mockRejectedValue(failure)
	await expect(writeCache(logger(), cache, compiled(), 'code', path, 'dts', true, fp)).rejects.toBe(failure)
	expect(cache.writeArtifacts).toHaveBeenCalledTimes(1)
})
it('a synchronous artifact failure stops before publishing generated code', () => {
	const cache = probe()
	cache.writeArtifactsSync.mockImplementation(() => {
		throw new Error('storage')
	})
	expect(() => writeCacheSync(logger(), cache, compiled(), 'code', path, 'mjs', true, fp)).toThrow('storage')
	expect(cache.writeMjsSync).not.toHaveBeenCalled()
})
it('CJS persists reusable artifacts even without dedicated generated-file storage', async () => {
	const cache = probe()
	const value = compiled()
	await writeCache(logger(), cache, value, 'code', path, 'cjs', true, fp)
	expect(cache.writeArtifacts.mock.calls).toEqual([[path, value, fp]])
	expect(cache.writeMjs).not.toHaveBeenCalled()
	expect(cache.writeDts).not.toHaveBeenCalled()
})
it('TypeScript code never replaces the declaration or JavaScript sidecars', () => {
	const cache = probe()
	writeCacheSync(logger(), cache, compiled(), 'ts code', path, 'ts', false, fp)
	expect(cache.writeDtsSync).not.toHaveBeenCalled()
	expect(cache.writeMjsSync).not.toHaveBeenCalled()
	expect(cache.writeArtifactsSync).not.toHaveBeenCalled()
})
