import { logAllErrors } from '@tevm/effect'
import { catchTag, catchTags, either, fail, flatMap, gen, logDebug, tap, tapError } from 'effect/Effect'
import { mergeConfigs, withDefaults } from './config/index.js'
import { loadFoundryConfig } from './foundry/index.js'
import { InvalidJsonConfigError, isMissingFile, loadJsonConfig } from './json/loadJsonConfig.js'
import { loadRemappings } from './json/loadRemappingstxt.js'
import { getTevmConfigFromTsConfig, loadTsConfig } from './tsconfig/index.js'

/**
 * @typedef {import("./tsconfig/index.js").LoadTsConfigError | import("./tsconfig/index.js").GetTevmConfigFromTsConfigError | import("./foundry/index.js").LoadFoundryConfigError | InvalidJsonConfigError} LoadConfigErrorType
 */

/**
 * Error class for {@link loadConfig}
 */
export class LoadConfigError extends Error {
	/**
	 * @type {LoadConfigError['_tag']}
	 * @override
	 */
	name
	/**
	 * @type {LoadConfigErrorType['_tag']}
	 **/
	_tag
	/**
	 * @param {string} configFilePath
	 * @param {LoadConfigErrorType} underlyingError
	 **/
	constructor(configFilePath, underlyingError) {
		super(
			`${underlyingError._tag}: Unable to load config from ${configFilePath}
${underlyingError.message}`,
			{ cause: underlyingError.cause },
		)
		this._tag = underlyingError._tag
		this.name = underlyingError._tag
	}
}

/**
 * Loads the Tevm configuration from a project directory.
 * @param {string} configFilePath Project directory
 * @returns {import("effect/Effect").Effect<import("./types.js").ResolvedCompilerConfig, LoadConfigError, never>}
 * @example
 * ```ts
 * import { runPromise } from 'effect/Effect'
 * import { loadConfig } from '@tevm/config'
 *
 * const config = await runPromise(loadConfig('.'))
 * console.log(config)
 * ```
 */
export const loadConfig = (configFilePath) => {
	const userConfig = logDebug(`loadConfig: loading userConfig at ${JSON.stringify(configFilePath)}`).pipe(
		flatMap(() => loadJsonConfig(configFilePath)),
		catchTag('FailedToReadConfigError', (missing) => {
			if (!isMissingFile(missing.cause)) return fail(missing)
			return loadTsConfig(configFilePath).pipe(
				flatMap((tsConfig) => getTevmConfigFromTsConfig(tsConfig, configFilePath)),
				catchTag('FailedToReadConfigError', (error) => fail(isMissingFile(error.cause) ? missing : error)),
				catchTag('NoPluginInTsConfigFoundError', () => fail(missing)),
			)
		}),
	)
	const sources = gen(function* () {
		// A nonempty remappings.txt can be the only Tevm configuration. Preserve
		// parse and read errors, and read each source only once per load.
		const user = yield* either(userConfig)
		if (user._tag === 'Left' && (user.left._tag !== 'FailedToReadConfigError' || !isMissingFile(user.left.cause))) {
			return yield* fail(user.left)
		}
		const mappings = yield* loadRemappings(configFilePath)
		if (user._tag === 'Left' && !mappings.remappings) return yield* fail(user.left)
		/** @type {import('./types.js').CompilerConfig} */
		const config = user._tag === 'Right' ? user.right : {}
		const foundry = yield* loadFoundryConfig(config.foundryProject, configFilePath)
		return [config, foundry, mappings]
	})
	/**
	 * @param {LoadConfigErrorType} error
	 * @returns {import("effect/Effect").Effect<never, LoadConfigError, never>}
	 */
	const handleError = (error) => {
		return fail(new LoadConfigError(configFilePath, error))
	}
	return sources.pipe(
		tap(([userConfig, foundryConfig, remappingsConfig]) =>
			logDebug(
				`loadConfig: Config read CompilerConfigs ${JSON.stringify({
					userConfig,
					foundryConfig,
					remappingsConfig,
				})}`,
			),
		),
		flatMap(mergeConfigs),
		tap((mergedConfigs) =>
			logDebug(
				`loadConfig: Config read CompilerConfigs ${JSON.stringify({
					mergedConfigs,
				})}`,
			),
		),
		flatMap(withDefaults),
		tapError(logAllErrors),
		catchTags({
			FailedToReadConfigError: handleError,
			FoundryConfigError: handleError,
			FoundryNotFoundError: handleError,
			InvalidConfigError: handleError,
			InvalidRemappingsError: handleError,
			ParseJsonError: handleError,
			InvalidJsonConfigError: handleError,
		}),
		tap((config) => logDebug(`loadConfig: Config loaded ${JSON.stringify({ config })}`)),
	)
}
