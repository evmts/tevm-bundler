import path from 'node:path'
import { defaultConfig, loadConfig } from '@tevm/config'
import { catchTag, type Effect, map, succeed } from 'effect/Effect'
import { withMinimumLogLevel } from 'effect/Logger'
import { None } from 'effect/LogLevel'

type LoadedConfig = ReturnType<typeof loadConfig>
type ResolvedConfig = Effect.Success<LoadedConfig>
type ProjectConfig = Effect<{ projectRoot: string; config: ResolvedConfig }, Effect.Error<LoadedConfig>>

/**
 * Makes `libs` and `remappings` absolute. Import resolution is relative to `process.cwd()`, which is
 * the project root for a bundler but can be any directory for a language server. A remapping target
 * is a string prefix, so its trailing separator is kept.
 */
const resolveFrom = (projectRoot: string, config: ResolvedConfig): ResolvedConfig => ({
	...config,
	libs: config.libs.map((lib) => path.resolve(projectRoot, lib)),
	remappings: Object.fromEntries(
		Object.entries(config.remappings).map(([prefix, target]) => [
			prefix,
			path.isAbsolute(target) ? target : `${projectRoot}/${target}`,
		]),
	),
})

/**
 * Loads the config nearest to a contract, from its directory upwards. The directory that holds the
 * config is the project root. Without a config, the defaults apply in the contract's directory. An
 * invalid config fails instead of falling through to a parent directory.
 */
export const loadProjectConfig = (fileName: string): ProjectConfig => {
	const contractDir = path.dirname(path.resolve(fileName))
	const search = (projectRoot: string): ProjectConfig =>
		loadConfig(projectRoot).pipe(
			map((config) => ({ projectRoot, config: resolveFrom(projectRoot, config) })),
			catchTag('FailedToReadConfigError', () => {
				const parent = path.dirname(projectRoot)
				return parent === projectRoot ? succeed({ projectRoot: contractDir, config: defaultConfig }) : search(parent)
			}),
		)
	// `loadConfig` logs an error for every directory without a config, which is expected here.
	return search(contractDir).pipe(withMinimumLogLevel(None))
}
