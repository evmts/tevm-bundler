import { resolve } from 'node:path'
import { resolveArtifacts, resolveArtifactsSync } from '@tevm/compiler'
import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { beforeEach, expect, it, vi } from 'vitest'
import { bundler } from './bundler.js'
import { compiled, logger, probe, snapshot } from './testing-utils.probe.js'
import { files } from './testing-utils.project.js'

vi.mock('@tevm/compiler', () => ({ resolveArtifacts: vi.fn(), resolveArtifactsSync: vi.fn() }))
const root = resolve('workspace')
const id = resolve(root, 'Entry.sol').replaceAll('\\', '/')
const args = ['./Entry.sol', root, false, true] as const
beforeEach(() => {
	vi.mocked(resolveArtifacts).mockReset().mockResolvedValue(compiled())
	vi.mocked(resolveArtifactsSync).mockReset().mockReturnValue(compiled())
})
const cold = () => {
	const cache = probe()
	const log = logger()
	const client = bundler(defaultConfig, log, files, solc, cache, '@tevm/contract')
	return { cache, log, client }
}
it('cold ESM persistence carries the exact identity used for the lookup', async () => {
	const { client, cache } = cold()
	const result = await client.resolveEsmModule(...args)
	const fingerprint = cache.readArtifacts.mock.calls[0]![1]
	expect(cache.writeArtifacts).toHaveBeenCalledWith(id, expect.objectContaining(compiled()), fingerprint)
	expect(cache.writeMjs).toHaveBeenCalledWith(id, result.code)
})
it('sync compilation receives the same normalized id as declaration persistence', () => {
	const { client, cache } = cold()
	const result = client.resolveDtsSync(...args)
	expect(vi.mocked(resolveArtifactsSync).mock.calls[0]?.[0]).toBe(id)
	expect(cache.writeDtsSync.mock.calls).toEqual([[id, result.code]])
	expect(cache.writeArtifactsSync.mock.calls[0]?.[2]).toBe(cache.readArtifactsSync.mock.calls[0]?.[1])
})
it('an asynchronous cache read failure falls through to compilation and repopulation', async () => {
	const { client, cache, log } = cold()
	cache.readArtifacts.mockRejectedValue(new Error('offline'))
	await client.resolveEsmModule(...args)
	expect(resolveArtifacts).toHaveBeenCalledTimes(1)
	expect(cache.writeArtifacts).toHaveBeenCalledTimes(1)
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining(id))
})
it('stale import metadata forces recompilation even if generated code exists', () => {
	const { client, cache } = cold()
	cache.readArtifactsSync.mockReturnValue({
		...compiled(),
		modules: { [id]: { id, rawCode: null, code: null, importedIds: ['/dep.sol'] } },
	})
	cache.readMjsSync.mockReturnValue('old')
	const result = client.resolveEsmModuleSync(...args)
	expect(resolveArtifactsSync).toHaveBeenCalledTimes(1)
	expect(cache.readMjsSync).not.toHaveBeenCalled()
	expect(cache.writeMjsSync).toHaveBeenCalledWith(id, result.code)
})
it('a failed background artifact write does not retract successful runtime generation', async () => {
	const { client, cache, log } = cold()
	cache.writeArtifacts.mockRejectedValue(new Error('storage unavailable'))
	const result = await client.resolveEsmModule(...args)
	await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.stringContaining('storage unavailable')))
	expect(cache.writeMjs).toHaveBeenCalledWith(id, result.code)
	expect(result.code).toContain('export const Item0')
})
it('a synchronous write exception returns the compiled declaration', () => {
	const { client, cache, log } = cold()
	cache.writeArtifactsSync.mockImplementation(() => {
		throw new Error('write blocked')
	})
	expect(client.resolveDtsSync(...args).code).toContain('export const Item0: Contract')
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining('write blocked'))
})
it('a missing artifact set persists an explanatory declaration only', async () => {
	vi.mocked(resolveArtifacts).mockResolvedValue(snapshot())
	const { client, cache, log } = cold()
	const result = await client.resolveDts(...args)
	expect(result.code).toContain('// there were no artifacts for ./Entry.sol')
	expect(cache.writeArtifacts).not.toHaveBeenCalled()
	expect(cache.writeDts).toHaveBeenCalledWith(id, result.code)
	expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('./Entry.sol'))
})
it('compiler failure cannot publish an ESM sidecar or new artifacts', async () => {
	const error = new Error('compilation failed')
	vi.mocked(resolveArtifacts).mockRejectedValue(error)
	const { client, cache } = cold()
	await expect(client.resolveEsmModule(...args)).rejects.toBe(error)
	expect(cache.writeArtifacts).not.toHaveBeenCalled()
	expect(cache.writeMjs).not.toHaveBeenCalled()
})
it('the compiler receives ABI-only output flags when a bytecode entry misses', () => {
	const { client } = cold()
	client.resolveCjsModuleSync('./Entry.sol', root, false, false)
	expect(vi.mocked(resolveArtifactsSync).mock.calls[0]?.slice(4, 6)).toEqual([false, false])
})
it('an AST-only selection is passed through without requesting bytecode', async () => {
	const { client, cache } = cold()
	await client.resolveTsModule('./Entry.sol', root, true, false)
	expect(vi.mocked(resolveArtifacts).mock.calls[0]?.slice(4, 6)).toEqual([true, false])
	expect(JSON.parse(cache.writeArtifacts.mock.calls[0]![2]!).outputSelection).toEqual({
		includeAst: true,
		includeBytecode: false,
		version: 2,
	})
})
