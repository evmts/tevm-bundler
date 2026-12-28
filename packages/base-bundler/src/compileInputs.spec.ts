import { resolve } from 'node:path'
import { defaultConfig, type ResolvedCompilerConfig } from '@tevm/config'
import solc from 'solc'
import { expect, it, vi } from 'vitest'
import { createCompileFingerprint } from './createCompileFingerprint.js'
import { resolveCacheKey } from './resolveCacheKey.js'

type Compiler = Parameters<typeof createCompileFingerprint>[1]
const config: ResolvedCompilerConfig = {
	...defaultConfig,
	foundryProject: false,
	libs: ['lib', 'vendor'],
	jsonAsConst: ['abi.json'],
	remappings: { 'z/': 'vendor/', 'a/': 'lib/' },
}
const fingerprint = (
	overrides: Partial<ResolvedCompilerConfig> = {},
	version: Compiler['version'] = '0.8.39',
	ast = false,
	bytecode = false,
) => createCompileFingerprint({ ...config, ...overrides }, { ...solc, version } as Compiler, ast, bytecode)
it('orders remapping keys independently of declaration order', () => {
	expect(fingerprint({ remappings: { 'a/': 'lib/', 'z/': 'vendor/' } })).toBe(fingerprint())
})
it('records a remapped target change even if all prefix names match', () => {
	expect(fingerprint({ remappings: { ...config.remappings, 'a/': 'next/' } })).not.toBe(fingerprint())
})
it('tracks newly available import prefixes', () => {
	expect(fingerprint({ remappings: { ...config.remappings, 'new/': 'lib/' } })).not.toBe(fingerprint())
})
it('preserves library precedence in the stored configuration', () => {
	expect(JSON.parse(fingerprint()).config.libs).toEqual(['lib', 'vendor'])
	expect(fingerprint({ libs: ['vendor', 'lib'] })).not.toBe(fingerprint())
})
it('retains repeated library roots in the serialized inputs', () => {
	expect(JSON.parse(fingerprint({ libs: ['lib', 'lib'] })).config.libs).toEqual(['lib', 'lib'])
})
it('captures foundry project enablement', () => {
	expect(fingerprint({ foundryProject: true })).not.toBe(fingerprint())
})
it('distinguishes custom foundry project settings from automatic discovery', () => {
	expect(fingerprint({ foundryProject: 'tools/forge' })).not.toBe(fingerprint({ foundryProject: true }))
})
it('retains ordered ABI glob patterns as an array', () => {
	expect(JSON.parse(fingerprint({ jsonAsConst: ['one/*.json', 'two/*.json'] })).config.jsonAsConst).toEqual([
		'one/*.json',
		'two/*.json',
	])
})
it('moving the cache alone leaves compilation identity intact', () => {
	expect(fingerprint({ cacheDir: 'elsewhere' })).toBe(fingerprint())
})
it('debug logging does not change compilation identity', () => {
	expect(fingerprint({ debug: true })).toBe(fingerprint({ debug: false }))
})
it('accepts a string version and a version method interchangeably', () => {
	expect(fingerprint({}, () => '0.8.39')).toBe(fingerprint())
})
it('preserves compiler build metadata verbatim', () => {
	const version = '0.8.39+commit.abc.Emscripten.clang'
	expect(JSON.parse(fingerprint({}, version)).solcVersion).toBe(version)
})
it('obtains one compiler version snapshot per fingerprint', () => {
	const version = vi.fn(() => '0.8.39')
	fingerprint({}, version)
	expect(version).toHaveBeenCalledTimes(1)
})
it('an unavailable compiler version omits only that field', () => {
	const { config, outputSelection } = JSON.parse(fingerprint())
	expect(
		JSON.parse(
			fingerprint({}, () => {
				throw new Error('version unavailable')
			}),
		),
	).toStrictEqual({ config, outputSelection })
})
it('an AST request identifies the source-map capable artifact layout', () => {
	expect(JSON.parse(fingerprint({}, '0.8.39', true, false)).outputSelection).toStrictEqual({
		includeAst: true,
		includeBytecode: false,
		version: 2,
	})
})
it('bytecode-only requests stay independent of the AST layout revision', () => {
	expect(JSON.parse(fingerprint({}, '0.8.39', false, true)).outputSelection).toStrictEqual({
		includeAst: false,
		includeBytecode: true,
	})
})
it('different compiler output flags survive a missing version', () => {
	const unavailable = () => {
		throw new Error('offline')
	}
	expect(fingerprint({}, unavailable, true, false)).not.toBe(fingerprint({}, unavailable, true, true))
})
it('canonicalization leaves caller library and remapping iteration order untouched', () => {
	const before = JSON.stringify(config)
	fingerprint()
	expect(JSON.stringify(config)).toBe(before)
})
const root = resolve('workspace')
const slash = (s: string) => s.replaceAll('\\', '/')
it('resolves local source names against the caller directory', () => {
	expect(resolveCacheKey('./src/Entry.sol', root)).toBe(slash(resolve(root, 'src/Entry.sol')))
})
it('an absolute entry key is independent of the caller directory', () => {
	const entry = resolve(root, 'Entry.sol')
	expect(resolveCacheKey(entry, resolve('other'))).toBe(slash(entry))
})
it('relative and absolute aliases share a local cache entry', () => {
	expect(resolveCacheKey('./src/./File.sol', root)).toBe(resolveCacheKey(resolve(root, 'src/File.sol'), root))
})
it('normalizes backslashes in a local cache id', () => {
	expect(resolveCacheKey('./src\\Entry.sol', root)).toBe(slash(resolve(root, 'src/Entry.sol')))
})
it('bare Solidity file names defer to package lookup', () => {
	expect(resolveCacheKey('Utils.sol', root)).toBeUndefined()
})
it('scoped package imports do not preselect a local cache path', () => {
	expect(resolveCacheKey('@library/core/Entry.sol', root)).toBeUndefined()
})
it('passes a non-Solidity package id through to compiler validation', () => {
	expect(resolveCacheKey('library/build.json', root)).toBe('library/build.json')
})
