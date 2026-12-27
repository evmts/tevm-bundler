import { runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import type { CompilerConfig } from '../types.js'
import { mergeConfigs } from './mergeConfigs.js'
import { defaultConfig, withDefaults } from './withDefaults.js'

const merge = (...layers: CompilerConfig[]) => runSync(mergeConfigs(layers))
const resolved = (...layers: CompilerConfig[]) => runSync(withDefaults(merge(...layers)))

describe('layered project options', () => {
	it('does not introduce defaults before all layers have been considered', () => {
		expect(merge()).toStrictEqual({
			libs: [],
			remappings: {},
			debug: undefined,
			cacheDir: undefined,
			foundryProject: undefined,
			jsonAsConst: undefined,
		})
	})

	it('lets a project explicitly disable inherited debug output', () => {
		expect(merge({ debug: true }, { debug: false }, {}).debug).toBe(false)
	})

	it('allows a leaf project to turn off a parent Forge command', () => {
		expect(merge({ foundryProject: 'tools/forge' }, { foundryProject: false }).foundryProject).toBe(false)
	})

	it('replaces automatic Forge selection with a command path', () => {
		expect(merge({ foundryProject: true }, { foundryProject: 'bin/forge' }).foundryProject).toBe('bin/forge')
	})

	it('keeps an explicitly empty cache directory distinct from an absent one', () => {
		expect(resolved({ cacheDir: 'build' }, { cacheDir: '' }).cacheDir).toBe('')
	})

	it('preserves earlier scalar values across explicit undefined fields', () => {
		const parent = { debug: true, cacheDir: 'custom', foundryProject: 'tools/forge' }
		expect(merge(parent, { debug: undefined, cacheDir: undefined, foundryProject: undefined })).toMatchObject(parent)
	})

	it('selects independent winners for different fields', () => {
		expect(
			merge(
				{ cacheDir: 'one', debug: false },
				{ debug: true, cacheDir: 'two' },
				{ foundryProject: true },
				{ debug: false },
			),
		).toMatchObject({
			cacheDir: 'two',
			debug: false,
			foundryProject: true,
		})
	})

	it('can clear inherited JSON patterns with an empty array', () => {
		expect(resolved({ jsonAsConst: '**/*.json' }, { jsonAsConst: [] }).jsonAsConst).toEqual([])
	})

	it('treats a later empty remapping table as additive', () => {
		expect(merge({ remappings: { 'lib/': 'vendor/' } }, { remappings: {} }).remappings).toEqual({ 'lib/': 'vendor/' })
	})

	it('overwrites only the colliding key while keeping siblings from each source', () => {
		expect(merge({ remappings: { a: 'A', b: 'B' } }, { remappings: { a: 'override', c: 'C' } }).remappings).toEqual({
			a: 'override',
			b: 'B',
			c: 'C',
		})
	})

	it('keeps overlapping prefixes independent when overriding the parent', () => {
		expect(
			merge({ remappings: { 'pkg/': 'old', 'pkg/core/': 'core' } }, { remappings: { 'pkg/': 'new' } }).remappings,
		).toEqual({ 'pkg/': 'new', 'pkg/core/': 'core' })
	})

	it('accepts an empty remapping target from a higher priority source', () => {
		expect(merge({ remappings: { alias: 'lib' } }, { remappings: { alias: '' } }).remappings).toEqual({ alias: '' })
	})

	it('does not erase library search paths with an empty later layer', () => {
		expect(merge({ libs: ['vendor'] }, { libs: [] }).libs).toEqual(['vendor'])
	})

	it('preserves distinct path spellings in the library search order', () => {
		expect(merge({ libs: ['lib', './lib'] }, { libs: ['lib/', 'lib', 'Lib'] }).libs).toEqual([
			'lib',
			'./lib',
			'lib/',
			'Lib',
		])
	})

	it('merges frozen inputs without reversing their order', () => {
		const layers = [{ cacheDir: 'shared' }, { cacheDir: 'project' }]
		Object.freeze(layers)
		expect(runSync(mergeConfigs(layers)).cacheDir).toBe('project')
		expect(layers.map((layer) => layer.cacheDir)).toEqual(['shared', 'project'])
	})

	it('takes a detached copy of merged collections', () => {
		const first = { libs: ['a'], remappings: { box: 'v1' } }
		const output = merge(first)
		first.libs.push('b')
		first.remappings.box = 'v2'
		expect(output).toMatchObject({ libs: ['a'], remappings: { box: 'v1' } })
	})
})

describe('normalizing a final configuration', () => {
	it('resolves an empty layer stack to the public defaults', () => {
		expect(resolved()).toStrictEqual(defaultConfig)
	})

	it('keeps comma-separated glob alternatives in a single pattern', () => {
		const glob = '{out,artifacts}/**/*.abi.json'
		expect(runSync(withDefaults({ jsonAsConst: glob })).jsonAsConst).toEqual([glob])
	})

	it('retains order and duplicates in an explicit pattern list', () => {
		const patterns = ['b', 'a', 'b']
		expect(resolved({ jsonAsConst: patterns }).jsonAsConst).toEqual(patterns)
	})

	it('allocates separate library lists and remapping records for defaulted projects', () => {
		const a = runSync(withDefaults({}))
		const b = runSync(withDefaults({}))
		expect(a.libs).not.toBe(b.libs)
		expect(a.remappings).not.toBe(b.remappings)
	})
})
