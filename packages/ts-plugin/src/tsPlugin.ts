import { createCache } from '@tevm/bundler-cache'
import { defaultConfig, loadConfig } from '@tevm/config'
import { catchTag, runSync, succeed } from 'effect/Effect'
import { withMinimumLogLevel } from 'effect/Logger'
import { None } from 'effect/LogLevel'
import type typescript from 'typescript/lib/tsserverlibrary.js'
import { getDefinitionServiceDecorator } from './decorators/getDefinitionAtPosition.js'
import {
	getScriptKindDecorator,
	getScriptSnapshotDecorator,
	resolveModuleNameLiteralsDecorator,
} from './decorators/index.js'
import { createFileAccessObject, createRealFileAccessObject } from './factories/fileAccessObject.js'
import { createLogger, decorateHost } from './factories/index.js'
import { isSolidity } from './utils/index.js'

/**
 * TypeScript server plugin factory that enables Solidity support in TypeScript.
 * This plugin allows direct importing of .sol files in TypeScript with proper
 * type definitions, code navigation, and IDE support.
 *
 * The plugin works by decorating the TypeScript language service to handle
 * Solidity files, compile them with solc, and provide TypeScript definitions.
 *
 * Add to your tsconfig.json:
 * @example
 * ```json
 * {
 *   "compilerOptions": {
 *     "plugins": [{ "name": "@tevm/ts-plugin" }]
 *   }
 * }
 * ```
 *
 * @see https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin
 * @see https://github.com/microsoft/TypeScript/wiki/Writing-a-Language-Service-Plugin#decorator-creation
 */
export const tsPlugin: typescript.server.PluginModuleFactory = (modules) => {
	return {
		create: (createInfo) => {
			const logger = createLogger(createInfo)

			const config = runSync(
				loadConfig(createInfo.project.getCurrentDirectory()).pipe(
					// loadConfig logs raw causes before recovery. Keep them off tsserver's output stream.
					withMinimumLogLevel(None),
					catchTag('FailedToReadConfigError', () => {
						logger.warn('Unable to read Tevm configuration. Using defaults.')
						return succeed(defaultConfig)
					}),
				),
			)
			// The service already belongs to tsserver and may be wrapped by earlier
			// plugins. Capture the host hooks before installing ours on that same host
			// so delegation and cache reads always reach the original snapshots.
			const host = createInfo.languageServiceHost
			const original: typescript.LanguageServiceHost = Object.assign(Object.create(host), {
				getScriptKind: host.getScriptKind?.bind(host),
				getScriptSnapshot: host.getScriptSnapshot?.bind(host),
				getScriptVersion: host.getScriptVersion?.bind(host),
				resolveModuleNameLiterals: host.resolveModuleNameLiterals?.bind(host),
				resolveModuleNames: host.resolveModuleNames?.bind(host),
			})
			const fao = createFileAccessObject(original)
			const root = createInfo.project.getCurrentDirectory()
			const cache = createCache(config.cacheDir, createRealFileAccessObject(original, root), root)
			const decorated = decorateHost(
				getScriptKindDecorator,
				resolveModuleNameLiteralsDecorator,
				getScriptSnapshotDecorator(cache),
			)({ ...createInfo, languageServiceHost: original }, modules.typescript, logger, config, fao)

			if (createInfo.languageService) {
				host.getScriptKind = decorated.getScriptKind
				host.getScriptSnapshot = decorated.getScriptSnapshot
				host.getScriptVersion = decorated.getScriptVersion
				if (decorated.resolveModuleNameLiterals) {
					host.resolveModuleNameLiterals = decorated.resolveModuleNameLiterals
				} else {
					host.resolveModuleNames = decorated.resolveModuleNames
				}
			}
			return getDefinitionServiceDecorator(
				createInfo.languageService ?? modules.typescript.createLanguageService(decorated),
				config,
				logger,
				modules.typescript,
				fao,
				cache,
			)
		},
		getExternalFiles: (project) => {
			return project.getFileNames().filter(isSolidity)
		},
	}
}
