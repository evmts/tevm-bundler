import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flatMap, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../loadConfig.js'
import type { CompilerConfig } from '../types.js'
import { mergeConfigs } from './mergeConfigs.js'
import { withDefaults } from './withDefaults.js'

const merge = (...configs: CompilerConfig[]) => runSync(mergeConfigs(configs)).jsonAsConst
const resolve = (...configs: CompilerConfig[]) => runSync(mergeConfigs(configs).pipe(flatMap(withDefaults))).jsonAsConst

describe('jsonAsConst', () => {
	it('uses the last defined value across multiple sources', () => {
		expect(
			merge(
				{ jsonAsConst: ['first/*.json'] },
				{ jsonAsConst: ['second/*.json'] },
				{ jsonAsConst: undefined },
				{ libs: ['lib'] },
			),
		).toEqual(['second/*.json'])
	})

	it.each<{ empty: string | string[] }>([{ empty: [] }, { empty: '' }])(
		'lets an empty value override an earlier pattern: $empty',
		({ empty }) => {
			expect(merge({ jsonAsConst: '**/*.json' }, { jsonAsConst: empty })).toEqual(empty)
		},
	)

	it('replaces earlier string or array patterns', () => {
		const single = { jsonAsConst: 'a/*.json' }
		const many = { jsonAsConst: ['b/*.json', 'c/*.json'] }

		expect(resolve(single, many)).toEqual(['b/*.json', 'c/*.json'])
		expect(resolve(many, single)).toEqual(['a/*.json'])
	})

	it('defaults to an empty array when no source defines it', () => {
		expect(resolve({ libs: ['lib'] }, {})).toEqual([])
	})

	it('survives loadConfig when set in tsconfig.json', () => {
		const dir = mkdtempSync(join(tmpdir(), 'tevm-config-'))
		try {
			writeFileSync(
				join(dir, 'tsconfig.json'),
				JSON.stringify({
					compilerOptions: {
						plugins: [{ name: '@tevm/ts-plugin', jsonAsConst: 'abis/*.json' }],
					},
				}),
			)
			expect(runSync(loadConfig(dir)).jsonAsConst).toEqual(['abis/*.json'])
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})
