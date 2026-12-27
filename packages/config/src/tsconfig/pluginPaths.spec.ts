import { resolve } from 'node:path'
import { flip, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { getTevmConfigFromTsConfig } from './getTevmConfigFromTsConfig.js'
import type { TsConfig } from './loadTsConfig.js'

const root = resolve('example')
const path = (...segments: string[]) => resolve(root, ...segments).replaceAll('\\', '/')
const name = '@tevm/ts-plugin'
type Options = TsConfig['compilerOptions']
const plugin = (options: Options, settings: Record<string, unknown> = {}) =>
	getTevmConfigFromTsConfig({ compilerOptions: { plugins: [{ name, ...settings }], ...options } }, root)
const mappings = (paths: NonNullable<Options['paths']>, baseUrl?: string) =>
	runSync(plugin({ paths, baseUrl })).remappings

describe('plugin selection', () => {
	it('uses the first matching entry without merging later duplicates', () => {
		const result = runSync(
			plugin({
				plugins: [
					{ name, debug: false },
					{ name, debug: true, cacheDir: 'later' },
				],
			}),
		)
		expect(result.debug).toBe(false)
		expect(result.cacheDir).toBeUndefined()
	})

	it('reports an invalid first entry even when a later duplicate is usable', () => {
		expect(
			runSync(
				flip(
					plugin({
						plugins: [
							{ name, debug: 'yes' },
							{ name, debug: true },
						],
					}),
				),
			)._tag,
		).toBe('InvalidConfigError')
	})

	it('ignores Tevm-shaped options belonging to other plugins', () => {
		expect(
			runSync(
				plugin({
					plugins: [
						{ name: 'other', libs: 5 },
						{ name, cacheDir: 'ours' },
					],
				}),
			),
		).toMatchObject({ cacheDir: 'ours' })
	})

	it('does not infer a plugin from path aliases alone', () => {
		expect(runSync(flip(plugin({ plugins: [], paths: { '@/*': ['src/*'] } })))._tag).toBe(
			'NoPluginInTsConfigFoundError',
		)
	})

	it('requires an exact package name rather than a plugin subpath', () => {
		expect(runSync(flip(plugin({ plugins: [{ name: name + '/extra' }] })))._tag).toBe('NoPluginInTsConfigFoundError')
	})

	it('leaves an explicit plugin remapping relative when there is no TypeScript alias', () => {
		expect(runSync(plugin({ baseUrl: 'src' }, { remappings: { 'pkg/': 'local/' } })).remappings).toEqual({
			'pkg/': 'local/',
		})
	})
})

describe('compiler path projection', () => {
	it('resolves a wildcard folder against the project when baseUrl is omitted', () => {
		expect(mappings({ '@/*': ['generated/*'] })).toEqual({ '@/': path('generated') + '/' })
	})

	it('uses the alias directory marker even when the target has no trailing slash', () => {
		expect(mappings({ '@/*': ['generated'] })).toEqual({ '@/': path('generated') + '/' })
	})

	it('uses the target directory marker even for an exact alias', () => {
		expect(mappings({ token: ['contracts/*'] })).toEqual({ token: path('contracts') + '/' })
	})

	it('preserves a literal trailing slash on a target directory', () => {
		expect(mappings({ folder: ['contracts/'] })).toEqual({ folder: path('contracts') + '/' })
	})

	it('normalizes an exact file target without appending a directory separator', () => {
		expect(mappings({ Token: ['./generated/../src/Token.sol'] })).toEqual({ Token: path('src/Token.sol') })
	})

	it('lets absolute targets override a configured base directory', () => {
		const target = path('vendor/Box.sol')
		expect(mappings({ Box: [target] }, 'src')).toEqual({ Box: target })
	})

	it('represents an alias without alternatives by an empty target', () => {
		expect(mappings({ 'empty/*': [] })).toEqual({ 'empty/': '' })
	})

	it('keeps a bare star alias when mapping to the root', () => {
		expect(mappings({ '*': ['*'] })).toEqual({ '*': path() })
	})

	it('retains the last alias when two keys normalize to the same prefix', () => {
		expect(mappings({ 'pkg/*': ['first/*'], 'pkg/': ['second/*'] })).toEqual({ 'pkg/': path('second') + '/' })
	})

	it('gives compiler paths precedence over the same plugin prefix', () => {
		const settings = { remappings: { 'pkg/': 'manual/', 'other/': 'separate/' } }
		expect(runSync(plugin({ paths: { 'pkg/*': ['ts/*'] }, baseUrl: 'app' }, settings)).remappings).toEqual({
			'pkg/': path('app/ts') + '/',
			'other/': 'separate/',
		})
	})

	it('deduplicates a baseUrl already present later in the plugin library list', () => {
		const base = resolve(root, 'src')
		expect(runSync(plugin({ baseUrl: 'src' }, { libs: ['vendor', base, 'vendor'] })).libs).toEqual([base, 'vendor'])
	})

	it('does not inject the project directory for an empty baseUrl', () => {
		expect(runSync(plugin({ baseUrl: '' }, { libs: ['vendor'] })).libs).toEqual(['vendor'])
	})

	it('uses an absolute baseUrl for library lookup and alias projection', () => {
		const base = resolve(root, 'shared')
		const result = runSync(plugin({ baseUrl: base, paths: { 'lib/*': ['contracts/*'] } }))
		expect(result).toMatchObject({ libs: [base], remappings: { 'lib/': path('shared/contracts') + '/' } })
	})

	it('resolves a relative project argument before projecting aliases', () => {
		const effect = getTevmConfigFromTsConfig(
			{ compilerOptions: { plugins: [{ name }], paths: { token: ['Box.sol'] } } },
			'example',
		)
		expect(runSync(effect).remappings).toEqual({ token: path('Box.sol') })
	})
})
