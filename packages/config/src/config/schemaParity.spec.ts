import { formatErrorSync } from '@effect/schema/ArrayFormatter'
import { isParseError } from '@effect/schema/ParseResult'
import { either, flip, runSync } from 'effect/Effect'
import type { Either } from 'effect/Either'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import schema from '../../schemas/tevm.json' with { type: 'json' }
import { defineConfig } from '../defineConfig.js'
import { getTevmConfigFromTsConfig } from '../tsconfig/getTevmConfigFromTsConfig.js'
import type { CompilerConfig } from '../types.js'
import { InvalidConfigError, validateUserConfig } from './validateUserConfig.js'

const model = z.fromJSONSchema(schema as z.core.JSONSchema.JSONSchema)
const name = '@tevm/ts-plugin'

// For every option independently, omit the key or supply its valid or invalid
// representative. These are JSON documents, so omission never writes undefined.
const choices = {
	debug: [false, 'false'],
	cacheDir: ['', false],
	libs: [
		['lib', 'lib'],
		['lib', 0],
	],
	remappings: [
		{ a: '', b: 'lib/' },
		{ a: 'src/', b: null },
	],
	foundryProject: ['tools/forge', 0],
	jsonAsConst: ['', ['a.json', false]],
} satisfies { [K in keyof CompilerConfig]-?: [NonNullable<CompilerConfig[K]>, unknown] }

function documents() {
	let cases: Record<string, unknown>[] = [{}]
	for (const [key, [valid, invalid]] of Object.entries(choices)) {
		cases = cases.flatMap((entry) => [entry, { ...entry, [key]: valid }, { ...entry, [key]: invalid }])
	}
	return cases
}

// Union decoders may report multiple failures for a field. Compare the complete
// set of offending options independently of branch count, order, and wording.
function outcome(result: Either<CompilerConfig, Error>) {
	if (result._tag === 'Right') return { config: result.right }
	const error = result.left
	if (!(error instanceof InvalidConfigError) || !isParseError(error.cause)) throw error
	return { invalid: new Set(formatErrorSync(error.cause).map((issue) => issue.path[0])) }
}

describe('compiler options against the published JSON schema', () => {
	it('checks all combinations of omitted, valid and invalid fields in strict and plugin mode', () => {
		let valid = 0
		const seen = new Set<string>()
		for (const input of documents()) {
			const context = JSON.stringify(input)
			seen.add(context)
			const expected = model.safeParse(input)
			const compilerOptions = { plugins: [{ name, project: '../editor', ...input }] }
			const strict = outcome(runSync(either(validateUserConfig(() => input as CompilerConfig))))
			const plugin = outcome(runSync(either(getTevmConfigFromTsConfig({ compilerOptions }, '.'))))
			if (expected.success) {
				valid++
				const config = expected.data as CompilerConfig
				expect(strict, context).toStrictEqual({ config })
				expect(plugin, context).toStrictEqual({ config: { name, remappings: {}, ...config } })
			} else {
				const invalid = new Set(expected.error.issues.map((issue) => issue.path[0]))
				expect(strict, context).toStrictEqual({ invalid })
				expect(plugin, context).toStrictEqual({ invalid })
			}
		}
		expect(seen.size).toBe(3 ** 6)
		expect(valid).toBe(2 ** 6)
	})

	it('rejects an invalid plugin target even when a compiler alias would replace it', () => {
		const compilerOptions = {
			plugins: [{ name, project: '.', remappings: { 'pkg/': ['wrong'] } }],
			paths: { 'pkg/*': ['src/*'] },
		}
		const error = runSync(flip(getTevmConfigFromTsConfig({ compilerOptions }, '.')))
		expect(error).toBeInstanceOf(InvalidConfigError)
		if (!isParseError(error.cause)) throw error
		expect(formatErrorSync(error.cause).map((issue) => issue.path)).toContainEqual(['remappings', 'pkg/'])
	})

	it('revalidates a mutable factory on each run and keeps the last successful snapshot intact', () => {
		const libs: unknown[] = ['lib', 'lib']
		const patterns = ['first.json']
		const factory = () => ({ libs, jsonAsConst: patterns, foundryProject: false }) as CompilerConfig
		const task = defineConfig(factory).configFn('.')
		const first = runSync(task)
		libs.push(null)
		patterns.push('second.json')
		expect(runSync(flip(task))._tag).toBe('InvalidConfigError')
		libs[2] = 'vendor'
		expect(runSync(task)).toMatchObject({ libs: ['lib', 'vendor'], jsonAsConst: ['first.json', 'second.json'] })
		expect(first).toMatchObject({ libs: ['lib'], jsonAsConst: ['first.json'] })
	})
})
