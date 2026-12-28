import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import {
	decodeUnknownEither,
	optional,
	optionalWith,
	Record,
	Array as SArray,
	String as SString,
	Struct,
	Unknown,
} from '@effect/schema/Schema'
import { parseJson } from '@tevm/effect'
import { catchTag, fail, flatMap, logDebug, succeed, tap, try as tryEffect } from 'effect/Effect'
import { match } from 'effect/Either'
import { isMissingFile } from '../json/loadJsonConfig.js'

/**
 * Expected shape of tsconfig.json or jsconfig.json
 * @typedef {{ compilerOptions: { plugins?: ReadonlyArray<{ name: string, [option: string]: unknown }> | undefined, baseUrl?: string | undefined, paths?: Record<string, ReadonlyArray<string>> | undefined } }} TsConfig
 * @internal
 */

export class FailedToReadConfigError extends Error {
	/**
	 * @type {'FailedToReadConfigError'}
	 */
	_tag = 'FailedToReadConfigError'
	/**
	 * @param {string} configFilePath
	 * @param {object} [options]
	 * @param {unknown} [options.cause]
	 * @param {string} [options.file] The file that exists but could not be read
	 */
	constructor(configFilePath, options) {
		const unreadable = options?.file !== undefined && !isMissingFile(options.cause)
		super(unreadable ? `Failed to read ${options.file}` : `Failed to find ${configFilePath}/tsconfig.json`, options)
	}
}

/**
 * TypeError thrown when the user provided config factory is incorrectly typed
 * @internal
 */
export class InvalidTsConfigError extends TypeError {
	/**
	 * @type {'InvalidConfigError'}
	 */
	_tag = 'InvalidConfigError'
	/**
	 * @param {object} [options]
	 * @param {unknown} [options.cause]
	 */
	constructor(options) {
		super('Invalid tsconfig.json detected', options)
	}
}

/**
 * schema for tsconfig shape
 * @internal
 */
const STsConfig = Struct({
	compilerOptions: optionalWith(
		Struct({
			baseUrl: optional(SString),
			plugins: optional(
				SArray(
					// Keep the options next to `name`. `getTevmConfigFromTsConfig` validates those of `@tevm/ts-plugin`.
					Struct({ name: SString }, Record({ key: SString, value: Unknown })),
				),
			),
			paths: optional(Record({ key: SString, value: SArray(SString) })),
		}),
		{ default: () => ({}) },
	),
})

/**
 * @typedef {import("@tevm/effect").ParseJsonError | FailedToReadConfigError | InvalidTsConfigError} LoadTsConfigError
 * @internal
 */

/**
 * Syncronously loads an Tevm config from the given path
 * @param {string} configFilePath
 * @returns {import("effect/Effect").Effect<TsConfig, LoadTsConfigError, never>} the decoded contents of jsconfig.json when it exists, otherwise of tsconfig.json
 * @internal
 */
export const loadTsConfig = (configFilePath) => {
	const tsConfigPath = path.join(configFilePath, 'tsconfig.json')
	const jsConfigPath = path.join(configFilePath, 'jsconfig.json')

	let file = tsConfigPath
	return /** @type {import("effect/Effect").Effect<TsConfig, LoadTsConfigError, never>} */ (
		tryEffect({
			try: () => {
				file = existsSync(jsConfigPath) ? jsConfigPath : tsConfigPath
				return readFileSync(file, 'utf8')
			},
			catch: (cause) => new FailedToReadConfigError(configFilePath, { cause, file }),
		}).pipe(
			// parse the json
			flatMap(parseJson),
			flatMap((unvalidatedConfig) => {
				const res = decodeUnknownEither(STsConfig)(unvalidatedConfig, {
					errors: 'all',
					onExcessProperty: 'ignore',
				})
				return match(res, {
					onLeft: (left) => fail(new InvalidTsConfigError({ cause: left })),
					onRight: (right) => succeed(right),
				})
			}),
			catchTag('ParseJsonError', (cause) => fail(new InvalidTsConfigError({ cause }))),
			tap((tsConfig) => logDebug(`loading tsconfig from ${configFilePath}: ${JSON.stringify(tsConfig)}`)),
		)
	)
}
