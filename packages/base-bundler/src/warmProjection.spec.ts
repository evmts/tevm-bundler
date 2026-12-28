import { resolve } from 'node:path'
import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { expect, it } from 'vitest'
import { bundler } from './bundler.js'
import { compiled, logger, probe, snapshot } from './testing-utils.probe.js'
import { files } from './testing-utils.project.js'

const root = resolve('workspace')
const id = resolve(root, 'Entry.sol').replaceAll('\\', '/')
const args = ['./Entry.sol', root, false, true] as const
const warm = (value = compiled(), pkg: 'tevm/contract' | '@tevm/contract' = '@tevm/contract') => {
	const cache = probe(value)
	const log = logger()
	const client = bundler(defaultConfig, log, files, solc, cache, pkg)
	return { cache, log, client }
}
it('the cache and ESM sidecar use one normalized absolute id', async () => {
	const { cache, client } = warm()
	const result = await client.resolveEsmModule(...args)
	expect(cache.readArtifacts.mock.calls[0]?.[0]).toBe(id)
	expect(cache.readMjs.mock.calls).toEqual([[id]])
	expect(cache.writeMjs.mock.calls).toEqual([[id, result.code]])
})
it('generated declaration repair never touches the runtime sidecar', () => {
	const { cache, client } = warm()
	const result = client.resolveDtsSync(...args)
	expect(cache.writeDtsSync.mock.calls).toEqual([[id, result.code]])
	expect(cache.readMjsSync).not.toHaveBeenCalled()
	expect(cache.writeMjsSync).not.toHaveBeenCalled()
})
it('CommonJS warm hits do not trigger generated-file lookup or publication', () => {
	const { cache, client } = warm()
	client.resolveCjsModuleSync(...args)
	expect(cache.readDtsSync).not.toHaveBeenCalled()
	expect(cache.readMjsSync).not.toHaveBeenCalled()
	expect(cache.writeArtifactsSync).not.toHaveBeenCalled()
	expect(cache.writeMjsSync).not.toHaveBeenCalled()
	expect(cache.writeDtsSync).not.toHaveBeenCalled()
})
it('warm TypeScript generation bypasses all sidecars without issuing a cache warning', async () => {
	const { cache, client, log } = warm()
	await client.resolveTsModule(...args)
	expect(cache.readMjs).not.toHaveBeenCalled()
	expect(cache.readDts).not.toHaveBeenCalled()
	expect(cache.writeArtifacts).not.toHaveBeenCalled()
	expect(log.warn).not.toHaveBeenCalled()
})
it('all four public format methods request the same artifact identity', async () => {
	const { cache, client } = warm()
	await client.resolveTsModule(...args)
	await client.resolveDts(...args)
	client.resolveCjsModuleSync(...args)
	client.resolveEsmModuleSync(...args)
	const calls = [...cache.readArtifacts.mock.calls, ...cache.readArtifactsSync.mock.calls]
	expect(calls).toHaveLength(4)
	expect(new Set(calls.map(([key, fp]) => key + fp)).size).toBe(1)
	expect(JSON.parse(calls[0]![1]!).outputSelection).toEqual({ includeBytecode: true, includeAst: false })
})
it('contract package choice affects code without partitioning compiled artifacts', async () => {
	const one = warm()
	const two = warm(compiled(), 'tevm/contract')
	const a = await one.client.resolveEsmModule(...args)
	const b = await two.client.resolveEsmModule(...args)
	expect(one.cache.readArtifacts.mock.calls).toEqual(two.cache.readArtifacts.mock.calls)
	expect(a.code.replace('@tevm/contract', 'tevm/contract')).toBe(b.code)
	expect(a.code).not.toBe(b.code)
})
it('warm outputs expose module graph and optional compiler fields without leaking the cache container', async () => {
	const value = compiled()
	value.modules[id] = { id, code: 'contract Item0 {}', rawCode: 'contract Item0 {}', importedIds: [] }
	const result = await warm(value).client.resolveTsModule(...args)
	expect(result.modules).toEqual(value.modules)
	expect(result).not.toHaveProperty('artifacts')
	expect(result.solcInput).toBeUndefined()
	expect(result.solcOutput).toBeUndefined()
})
it('non-empty creation and runtime bytecodes receive independent hex prefixes', async () => {
	const { code } = await warm().client.resolveEsmModule(...args)
	expect(code).toContain('"bytecode": "0x6012"')
	expect(code).toContain('"deployedBytecode": "0x6034"')
})
it('ABI-only requests exclude a cached bytecode from the contract constructor', () => {
	const { code } = warm().client.resolveCjsModuleSync('./Entry.sol', root, false, false)
	const config = code.split('module.exports.Item0')[0]!
	expect(config).toContain('"humanReadableAbi"')
	expect(config).not.toContain('bytecode')
})
it('interface artifacts avoid a fabricated empty hex value', () => {
	const { code } = warm(
		snapshot({ bytecode: { object: '' }, deployedBytecode: { object: '' } }),
	).client.resolveEsmModuleSync(...args)
	expect(code).toContain('export const Item0')
	expect(code).not.toContain('"0x"')
})
it('the declaration for a deployable contract advertises both bytecode fields', () => {
	const { code } = warm().client.resolveDtsSync(...args)
	expect(code).toContain('Item0 Contract (with bytecode)')
	expect(code.match(/0x\$\{string\}/g)).toHaveLength(2)
})
it('the no-bytecode declaration identifies an interface even if bytecode was requested', async () => {
	const { code } = await warm(snapshot({ bytecode: { object: '' } })).client.resolveDts(...args)
	expect(code).toContain('Item0 Contract (no bytecode)')
	expect(code).not.toContain('0x$' + '{string}')
})
it('CommonJS exports one artifacts collection for multiple contracts', () => {
	const { code } = warm(snapshot({}, {}, {})).client.resolveCjsModuleSync('./Entry.sol', root, false, false)
	expect(code.match(/module\.exports\.artifacts =/g)).toHaveLength(1)
	expect(code.match(/module\.exports\.Item\d =/g)).toHaveLength(3)
})
it('the TypeScript path preserves literal inference without changing ESM bindings', async () => {
	const { client } = warm()
	const ts = await client.resolveTsModule(...args)
	const js = await client.resolveEsmModule(...args)
	expect(ts.code).toContain(' as const')
	expect(js.code).not.toContain(' as const')
	expect(ts.code).toContain('export const Item0 = createContract(')
	expect(js.code).toContain('export const Item0 = createContract(')
})
it('a declaration uses the explicitly selected type-only package import', () => {
	expect(warm(compiled(), 'tevm/contract').client.resolveDtsSync(...args).code).toContain(
		"import type { Contract } from 'tevm/contract'",
	)
})
it('NatSpec notices survive both JS and declaration projections', async () => {
	const value = compiled()
	value.artifacts['Item0']!.userdoc.notice = 'Current item count'
	const { client } = warm(value)
	expect((await client.resolveEsmModule(...args)).code).toContain(' * Current item count')
	expect(client.resolveDtsSync(...args).code).toContain('@notice Current item count')
})
it('an ESM read error preserves generated code and avoids a blind overwrite', async () => {
	const { client, cache, log } = warm()
	cache.readMjs.mockRejectedValue(new Error('read failed'))
	expect((await client.resolveEsmModule(...args)).code).toContain('export const Item0')
	expect(cache.writeMjs).not.toHaveBeenCalled()
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining('read failed'))
})
it('a rejected declaration repair still delivers generated types', async () => {
	const { client, cache, log } = warm()
	cache.writeDts.mockRejectedValue(new Error('cannot persist'))
	expect((await client.resolveDts(...args)).code).toContain('export const Item0: Contract')
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining('cannot persist'))
	expect(cache.writeArtifacts).not.toHaveBeenCalled()
})
it('a synchronous declaration read failure cannot mask an artifact hit', () => {
	const { client, cache, log } = warm()
	cache.readDtsSync.mockImplementation(() => {
		throw new Error('read failure')
	})
	expect(client.resolveDtsSync(...args).code).toContain('Item0')
	expect(cache.writeDtsSync).not.toHaveBeenCalled()
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining(id))
})
it('a synchronous stale module write failure leaves fresh output usable', () => {
	const { client, cache, log } = warm()
	cache.readMjsSync.mockReturnValue('obsolete')
	cache.writeMjsSync.mockImplementation(() => {
		throw new Error('write failure')
	})
	const result = client.resolveEsmModuleSync(...args)
	expect(result.code).toContain('export const Item0')
	expect(log.error).toHaveBeenCalledWith(expect.stringContaining('write failure'))
	expect(cache.writeArtifactsSync).not.toHaveBeenCalled()
})
it('a repaired module is reused on the next call after a transient write failure', async () => {
	const { client, cache } = warm()
	cache.writeMjs.mockRejectedValueOnce(new Error('retry'))
	const first = await client.resolveEsmModule(...args)
	const second = await client.resolveEsmModule(...args)
	cache.readMjs.mockResolvedValue(second.code)
	await client.resolveEsmModule(...args)
	expect(first.code).toBe(second.code)
	expect(cache.writeMjs.mock.calls).toEqual([
		[id, first.code],
		[id, second.code],
	])
})
