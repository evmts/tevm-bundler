import { catchTags, fail, flatMap, logDebug, map, tap } from 'effect/Effect'
import { mergeConfigs, validateUserConfig, withDefaults } from './config/index.js'
import { loadFoundryConfig } from './foundry/index.js'

/**
 * Error class for {@link defineConfig}
 */
export class DefineConfigError extends Error {
	/**
	 * @type {import("./types.js").DefineConfigErrorType['_tag']}
	 * @override
	 */
	name
	/**
	 * @type {import("./types.js").DefineConfigErrorType['_tag']}
	 **/
	_tag
	/**
	 * @param {string} configFilePath
	 * @param {import("./types.js").DefineConfigErrorType} underlyingError
	 **/
	constructor(configFilePath, underlyingError) {
		super(
			`${underlyingError._tag}: Unable to resolve Tevm CompilerConfig at ${configFilePath}
${underlyingError.message}`,
			{ cause: underlyingError.cause },
		)
		this._tag = underlyingError._tag
		this.name = underlyingError._tag
	}
}

/**
 * Creates a typed Tevm configuration from a factory.
 * @type {import("./types.js").DefineConfig}
 * @example
 * ```ts
 * import { defineConfig } from '@tevm/config'
 *
 * export default defineConfig(() => ({
 * 	libs: ['lib'],
 * 	remappings: {
 * 	  'foo': 'foo/bar'
 * 	}
 * }))
 * ```
 */
export const defineConfig = (configFactory) => ({
	configFn: (configFilePath) => {
		// Run the factory once per Effect run so Foundry loading and the merge share one validated snapshot.
		const configs = flatMap(validateUserConfig(configFactory), (userConfig) =>
			map(loadFoundryConfig(userConfig.foundryProject, configFilePath), (foundryConfig) => [userConfig, foundryConfig]),
		)
		/**
		 * @param {import("./types.js").DefineConfigErrorType} error
		 * @returns {import("effect/Effect").Effect<never, DefineConfigError, never>}
		 */
		const handleError = (error) => {
			return fail(new DefineConfigError(configFilePath, error))
		}
		return configs.pipe(
			tap(([userConfig, foundryConfig]) =>
				logDebug(
					`defineConfig: Config read CompilerConfigs ${JSON.stringify({
						userConfig,
						foundryConfig,
					})}`,
				),
			),
			flatMap(mergeConfigs),
			tap((mergedConfigs) => logDebug(`defineConfig: MergedConfigs ${JSON.stringify({ mergedConfigs })}`)),
			flatMap(withDefaults),
			catchTags({
				InvalidRemappingsError: handleError,
				InvalidConfigError: handleError,
				FoundryNotFoundError: handleError,
				FoundryConfigError: handleError,
				ConfigFnThrowError: handleError,
			}),
			tap((config) =>
				logDebug(
					`defineConfig: Added defaults. Config read ${JSON.stringify({
						config,
					})}`,
				),
			),
		)
	},
})
