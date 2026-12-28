import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { parseJson } from '@tevm/effect'
import { catchTag, die, fail, flatMap, logDebug, tap, try as tryEffect } from 'effect/Effect'
import { InvalidConfigError, validateUserConfig } from '../config/validateUserConfig.js'

/** @param {unknown} cause */
export const isMissingFile = (cause) =>
	typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT'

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
		super(unreadable ? `Failed to read ${options.file}` : `Failed to find tevm.config.json ${configFilePath}`, options)
	}
}

/**
 * TypeError thrown when the user provided config factory is incorrectly typed
 * @internal
 */
export class InvalidJsonConfigError extends TypeError {
	/**
	 * @type {'InvalidJsonConfigError'}
	 * @override
	 */
	name = 'InvalidJsonConfigError'
	/**
	 * @type {'InvalidJsonConfigError'}
	 */
	_tag = 'InvalidJsonConfigError'
	/**
	 * @param {object} [options]
	 * @param {unknown} [options.cause]
	 */
	constructor(options) {
		super('Invalid json detected', options)
	}
}

/**
 * @typedef {import("@tevm/effect").ParseJsonError | FailedToReadConfigError | InvalidJsonConfigError | InvalidConfigError} LoadJsonConfigError
 * @internal
 */

/**
 * Synchronously loads a Tevm config from the given path
 * @param {string} configFilePath
 * @returns {import("effect/Effect").Effect<import('../types.js').CompilerConfig, LoadJsonConfigError, never>} the validated contents of tevm.config.json, or of tevm.json when the first file is missing
 * @internal
 */
export const loadJsonConfig = (configFilePath) => {
	const tevmConfigPath0 = path.join(configFilePath, 'tevm.config.json')
	const tevmConfigPath1 = path.join(configFilePath, 'tevm.json')
	/**
	 * @param {string} configPath
	 */
	const readConfig = (configPath) =>
		tryEffect({
			try: () => readFileSync(configPath, 'utf8'),
			catch: (cause) => new FailedToReadConfigError(configFilePath, { cause, file: configPath }),
		})
	return readConfig(tevmConfigPath0).pipe(
		catchTag('FailedToReadConfigError', (error) =>
			isMissingFile(error.cause) ? readConfig(tevmConfigPath1) : fail(error),
		),
		flatMap(parseJson),
		catchTag('ParseJsonError', (cause) => fail(new InvalidJsonConfigError({ cause }))),
		flatMap((cfg) => validateUserConfig(() => /** @type {import('../types.js').CompilerConfig}*/ (cfg))),
		// it can't throw. Could clean this up via making validateUserConfig take a config instead of a factory
		catchTag('ConfigFnThrowError', (e) => die(e)),
		tap((tsConfig) => logDebug(`loading tsconfig from ${configFilePath}: ${JSON.stringify(tsConfig)}`)),
	)
}
