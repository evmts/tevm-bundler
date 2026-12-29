import { resolve } from 'node:path'
import { gen } from 'effect/Effect'
import { resolveImports } from './resolveImports.js'
import { formatPath } from './utils/formatPath.js'
import { invariant } from './utils/invariant.js'
import { safeFao } from './utils/safeFao.js'
import { updateImportPaths } from './utils/updateImportPath.js'
import { updatePragma } from './utils/updatePragma.js'

/**
 * @typedef {import("./resolveImports.js").ResolveImportsError | import("./utils/safeFao.js").ReadFileError | import("./utils/resolveImportPath.js").CouldNotResolveImportError | import("./utils/updatePragma.js").NoPragmaFoundError} ModuleFactoryError
 */

/**
 * Creates a module from the given module information.
 * This includes resolving all imports and creating a dependency graph.
 *
 * The graph uses the supplied entry path as its key, including for imports
 * back to the entry. Rewriting imports changes source offsets, so use rawCode
 * for the original text and code for compilation.
 *
 * The file access object reads dependency sources but does not locate them.
 * Relative and remapped imports become absolute paths without a disk lookup.
 * Package, library and absolute imports use Node resolution on the real file
 * system, so those files must exist on disk even with a custom reader.
 * @param {string} absolutePath
 * @param {string} rawCode
 * @param {Record<string, string>} remappings
 * @param {ReadonlyArray<string>} libs
 * @param {import("./types.js").FileAccessObject} fao Reads dependency sources after their paths are resolved
 * @param {boolean} sync Whether to run this synchronously or not
 * @returns {import("effect/Effect").Effect<Map<string, import("./types.js").ModuleInfo>, ModuleFactoryError, never>}
 * @example
 * ```ts
 * import { existsSync, readFileSync } from 'node:fs'
 * import { readFile } from 'node:fs/promises'
 * import { resolve } from 'node:path'
 * import { runPromise } from 'effect/Effect'
 * import { moduleFactory } from '@tevm/resolutions'
 *
 * const entry = resolve('Contract.sol')
 * const source = await readFile(entry, 'utf8')
 * const files = { readFile, readFileSync, existsSync, exists: async (file: string) => existsSync(file) }
 * const modules = await runPromise(moduleFactory(entry, source, {}, [], files, false))
 * console.log(modules.get(entry)?.importedIds)
 * ```
 */
export const moduleFactory = (absolutePath, rawCode, remappings, libs, fao, sync) => {
	return gen(function* (_) {
		const readFile = sync ? safeFao(fao).readFileSync : safeFao(fao).readFile
		const entryId = absolutePath
		const normalizedEntry = formatPath(resolve(formatPath(entryId)))
		// Keep one source per graph ID, including pending modules and the caller's unsaved entry.
		const sources = new Map([[entryId, rawCode]])
		const stack = [{ absolutePath, rawCode }]
		const modules =
			/** @type{Map<string, import("./types.js").ModuleInfo>} */
			(new Map())
		while (stack.length) {
			const nextItem = stack.pop()
			invariant(nextItem, 'Module should exist')
			const { absolutePath, rawCode } = nextItem

			if (modules.has(absolutePath)) continue

			// Keep the supplied key for graph.get(entryId), including on back edges.
			const importer = absolutePath === entryId ? normalizedEntry : absolutePath
			const imports = yield* _(resolveImports(importer, rawCode, remappings, libs, sync))
			const resolvedImports = imports.map((dep) =>
				dep.absolute === normalizedEntry ? { ...dep, updated: entryId } : dep,
			)

			modules.set(absolutePath, {
				id: absolutePath,
				rawCode,
				importedIds: resolvedImports.map(({ updated }) => updated),
				code: yield* _(updatePragma(yield* _(updateImportPaths(rawCode, resolvedImports)))),
			})

			for (const { absolute, updated } of resolvedImports) {
				let source = sources.get(updated)
				if (source === undefined) {
					source = yield* _(readFile(absolute, 'utf8'))
					sources.set(updated, source)
				}
				// Push every edge so repeated imports retain their position in the LIFO traversal.
				stack.push({ absolutePath: updated, rawCode: source })
			}
		}
		return modules
	})
}
