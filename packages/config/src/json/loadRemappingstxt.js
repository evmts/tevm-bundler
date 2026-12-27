import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { catchTag, die, fail, flatMap, logDebug, succeed, tap, try as tryEffect } from 'effect/Effect'
import { validateUserConfig } from '../config/validateUserConfig.js'
import { parseRemappings } from '../remappings/parseRemappings.js'
import { isMissingFile } from './loadJsonConfig.js'

/**
 * TypeError thrown when the user provided remappings is not properly formatted
 * @internal
 */
export class InvalidRemappingsError extends TypeError {
	/**
	 * @type {'InvalidRemappingsError'}
	 * @override
	 */
	name = 'InvalidRemappingsError'
	/**
	 * @type {'InvalidRemappingsError'}
	 */
	_tag = 'InvalidRemappingsError'
}

/**
 * @typedef {InvalidRemappingsError } LoadRemappingsError
 * @internal
 */

/**
 * Reads and validates remappings.txt in a project directory.
 * @param {string} configFilePath
 * @returns {import("effect/Effect").Effect<import('../types.js').CompilerConfig, LoadRemappingsError, never>} the configured remappings, if present
 * @internal
 */
export const loadRemappings = (configFilePath) => {
	const remappingsPath = path.join(configFilePath, 'remappings.txt')
	return tryEffect({
		try: () => readFileSync(remappingsPath, 'utf8'),
		catch: (cause) => new InvalidRemappingsError(`Failed to read ${remappingsPath}`, { cause }),
	}).pipe(
		catchTag('InvalidRemappingsError', (error) => (isMissingFile(error.cause) ? succeed('') : fail(error))),
		flatMap((remappings) => {
			// remappings.txt may use LF, CRLF or lone CR line endings
			const parsed = parseRemappings(remappings.split(/\r\n|\r|\n/), configFilePath)
			if ('invalid' in parsed) {
				return fail(
					new InvalidRemappingsError(
						`Invalid remapping ${parsed.invalid}. Remapping in remapping.txt should look like @solmate-utils/=lib/solmate/src/utils/`,
					),
				)
			}
			if (Object.keys(parsed.remappings).length === 0) {
				return succeed({})
			}
			return succeed(/** @type {import('../types.js').CompilerConfig} */ ({ remappings: parsed.remappings }))
		}),
		flatMap((cfg) => validateUserConfig(() => /** @type {import('../types.js').CompilerConfig}*/ (cfg))),
		// it can't thrw. Could clean this up via making validateUserConfig take a config instead of a factory
		catchTag('ConfigFnThrowError', (e) => die(e)),
		// internal error if this happens
		catchTag('InvalidConfigError', (e) => die(e)),
		tap((normalizedConfig) =>
			logDebug(`loading remappings from ${configFilePath}: ${JSON.stringify(normalizedConfig)}`),
		),
	)
}
