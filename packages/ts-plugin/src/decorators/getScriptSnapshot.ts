import { existsSync, writeFileSync } from 'node:fs'
import { bundler } from '@tevm/base-bundler'
import type { Cache } from '@tevm/bundler-cache'
import solc from 'solc'
import { createHostDecorator } from '../factories/index.js'
import { isSolidity } from '../utils/index.js'
import { resolveJsonAsConst } from '../utils/resolveJsonAsConst.js'

/**
 * Decorate `LangaugeServerHost.getScriptSnapshot` to return generated `.d.ts` file for `.sol` files
 * This will allow the language server to provide intellisense for `.sol` files
 * @see https://github.com/wagmi-dev/wagmi/blob/main/packages/cli/src/plugins/foundry.ts
 * TODO replace with modules for code reuse
 */
export const getScriptSnapshotDecorator = (solcCache: Cache) =>
	createHostDecorator(({ languageServiceHost }, ts, logger, config, fao) => {
		const dependencies = new Map<string, Set<string>>()
		return {
			getScriptVersion: (filePath) => {
				const version = languageServiceHost.getScriptVersion(filePath)
				const imports = dependencies.get(filePath)
				if (!imports?.size) return version
				return JSON.stringify([version, ...Array.from(imports, (path) => languageServiceHost.getScriptVersion(path))])
			},
			getScriptSnapshot: (filePath) => {
				if (filePath.endsWith('.json')) {
					return resolveJsonAsConst(config, filePath, fao, languageServiceHost, ts)
				}
				if (
					!isSolidity(filePath) ||
					!existsSync(filePath) ||
					existsSync(`${filePath}.d.ts`) ||
					existsSync(`${filePath}.ts`)
				) {
					return languageServiceHost.getScriptSnapshot(filePath)
				}
				try {
					// tsserver registers the original file with the project on its first snapshot.
					languageServiceHost.getScriptSnapshot(filePath)
					const imports = new Set<string>()
					dependencies.set(filePath, imports)
					const plugin = bundler(
						config,
						logger as any,
						{
							...fao,
							readFileSync: (file, encoding) => {
								// Track imports even if solc later rejects a dependency.
								if (file !== filePath && isSolidity(file)) imports.add(file)
								return fao.readFileSync(file, encoding)
							},
						},
						solc,
						solcCache,
					)
					const resolveBytecode = filePath.endsWith('.s.sol')
					const projectRoot = languageServiceHost.getCurrentDirectory?.() ?? process.cwd()
					const snapshot = plugin.resolveDtsSync(filePath, projectRoot, false, resolveBytecode)
					// Warm compilations can return without reading any source files.
					for (const source of Object.keys(snapshot.solcInput?.sources ?? {})) {
						if (source !== filePath) imports.add(source)
					}
					if (config.debug) {
						writeFileSync(
							`${filePath}.debug.d.ts`,
							`// Debug: the following snapshot is what tevm resolves ${filePath} to\n${snapshot.code}`,
						)
					}
					return ts.ScriptSnapshot.fromString(snapshot.code)
				} catch (e) {
					logger.error(`@tevm/ts-plugin: getScriptSnapshotDecorator was unable to resolve dts for ${filePath}`)
					logger.error(e as any)
					return ts.ScriptSnapshot.fromString('export {}')
				}
			},
		}
	})
