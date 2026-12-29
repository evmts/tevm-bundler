import { resolve } from 'node:path'
import { runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { mergeConfigs, validateUserConfig, withDefaults } from './config/index.js'
import { defineConfig } from './index.js'
import { getTevmConfigFromTsConfig } from './tsconfig/index.js'
import type { CompilerConfig } from './types.js'

const seed = Number(process.env['FUZZ_SEED'] ?? 0x7e5d115) >>> 0
const runs = Number(process.env['FUZZ_RUNS'] ?? 150)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('FUZZ_RUNS must be a positive integer')
const merge = (layers: CompilerConfig[]) => runSync(mergeConfigs(layers))
const normalize = (layer: CompilerConfig) => runSync(withDefaults(layer))

function check(offset: number, test: (layers: CompilerConfig[], index: number) => void) {
	let state = (seed + offset) >>> 0
	function int(limit: number) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * limit)
	}
	function pick<T>(values: readonly T[]): T {
		return values[int(values.length)] as T
	}
	function layer(): CompilerConfig {
		const patterns = ['build/*.json', '**/*.abi.json', 'abi/東京.json']
		return {
			debug: pick([true, false, undefined]),
			cacheDir: pick(['out', 'build', '', undefined]),
			foundryProject: pick([false, true, 'tools/forge', undefined]),
			jsonAsConst: pick([undefined, [], pick(patterns), patterns]),
			libs: Array.from({ length: int(6) }, () => pick(['lib', 'vendor', 'src', './lib', 'my lib'])),
			remappings: Object.fromEntries(
				Array.from({ length: int(5) }, () => [
					pick(['lib/', 'lib/core/', '@pkg/', 'Box']),
					pick(['v1/', 'v2/', 'source/', '']),
				]),
			),
		}
	}
	for (let i = 0; i < runs; i++) test(Array.from({ length: 1 + int(6) }, layer), i)
}

describe('seeded project layer properties', () => {
	it('selects the last explicit scalar per field', () => {
		check(1, (layers) => {
			const actual = merge(layers)
			for (const key of ['debug', 'cacheDir', 'foundryProject', 'jsonAsConst'] as const) {
				let expected: CompilerConfig[typeof key]
				for (const layer of layers) if (layer[key] !== undefined) expected = layer[key]
				expect(actual[key]).toEqual(expected)
			}
		})
	})

	it('retains precisely the first occurrence of each library', () => {
		check(2, (layers) => {
			const order = layers.flatMap((layer) => layer.libs ?? [])
			expect(merge(layers).libs).toEqual(order.filter((name, i) => order.indexOf(name) === i))
		})
	})

	it('uses independent last assignments for overlapping remapping prefixes', () => {
		check(3, (layers) => {
			const table: Record<string, string> = {}
			for (const layer of layers) Object.assign(table, layer.remappings)
			expect(merge(layers).remappings).toEqual(table)
		})
	})

	it('can regroup any adjacent sources before applying defaults', () => {
		check(4, (layers, i) => {
			const split = i % (layers.length + 1)
			const grouped = merge([merge(layers.slice(0, split)), merge(layers.slice(split))])
			expect(grouped).toStrictEqual(merge(layers))
		})
	})

	it('is unchanged by repeating an entire source stack', () => {
		check(5, (layers) => expect(merge(layers.concat(layers))).toStrictEqual(merge(layers)))
	})

	it('applying defaults twice leaves resolved configurations unchanged', () => {
		check(6, (layers) => {
			const once = normalize(merge(layers))
			expect(normalize(once)).toStrictEqual(once)
		})
	})

	it('survives a JSON round trip that discards optional undefined fields', () => {
		check(7, (layers) => {
			const fromFile = JSON.parse(JSON.stringify(layers)) as CompilerConfig[]
			expect(normalize(merge(fromFile))).toStrictEqual(normalize(merge(layers)))
		})
	})

	it('keeps programmatic resolution equivalent to validation, merging and normalization', () => {
		check(8, (layers) => {
			const input = { ...merge(layers), foundryProject: false }
			const validated = runSync(validateUserConfig(() => input))
			expect(runSync(defineConfig(() => input).configFn('.'))).toStrictEqual(normalize(merge([validated])))
		})
	})

	it('resolves generated directory aliases with exactly one final slash', () => {
		const root = resolve('project')
		check(9, (layers, i) => {
			const paths = Object.fromEntries(layers.map((_, j) => ['pkg' + j + '/*', ['dir' + j + '/*', 'fallback/*']]))
			const baseUrl = 'src' + i
			const compilerOptions = { baseUrl, paths, plugins: [{ name: '@tevm/ts-plugin' }] }
			const config = runSync(getTevmConfigFromTsConfig({ compilerOptions }, root))
			for (const j of layers.keys())
				expect(config.remappings?.['pkg' + j + '/']).toBe(resolve(root, baseUrl, 'dir' + j).replaceAll('\\', '/') + '/')
		})
	})
})
