import { all, die, fail, map } from 'effect/Effect'
import { resolveImportPath } from './utils/resolveImportPath.js'
import { scanSolidityImports } from './utils/scanSolidityImports.js'

class ImportDoesNotExistError extends Error {
	/**
	 * @type {'ImportDoesNotExistError'}
	 */
	_tag = 'ImportDoesNotExistError'
	/**
	 * @type {'ImportDoesNotExistError'}
	 * @override
	 */
	name = 'ImportDoesNotExistError'
	constructor() {
		super('Import does not exist')
	}
}

/**
 * @typedef {ImportDoesNotExistError | import("./utils/resolveImportPath.js").CouldNotResolveImportError} ResolveImportsError
 */

/**
 * Resolves the direct imports in a Solidity source in declaration order.
 * @param {string} absolutePath
 * @param {string} code
 * @param {Record<string, string>} remappings
 * @param {ReadonlyArray<string>} libs
 * @param {boolean} sync
 *
 * @returns {import("effect/Effect").Effect<ReadonlyArray<import("./types.js").ResolvedImport>, ResolveImportsError, never>}
 * @example
 * ```ts
 * import { readFile } from 'node:fs/promises'
 * import { resolve } from 'node:path'
 * import { runPromise } from 'effect/Effect'
 * import { resolveImports } from '@tevm/resolutions'
 *
 * const entry = resolve('Contract.sol')
 * const code = await readFile(entry, 'utf8')
 * const imports = await runPromise(resolveImports(entry, code, {}, [], false))
 * console.log(imports)
 * ```
 */
export const resolveImports = (absolutePath, code, remappings, libs, sync) => {
	if (typeof absolutePath !== 'string') {
		return die(`Type ${typeof absolutePath} is not of type string`)
	}
	if (typeof code !== 'string') {
		return die(`Type ${typeof code} is not of type string`)
	}
	if (typeof sync !== 'boolean') {
		return die(`Type ${typeof sync} is not of type boolean`)
	}
	const allImports =
		/** @type Array<import("effect/Effect").Effect<import("./types.js").ResolvedImport, import("./utils/resolveImportPath.js").CouldNotResolveImportError, >> */ ([])
	for (const { path: importPath } of scanSolidityImports(code)) {
		if (!importPath) {
			return fail(new ImportDoesNotExistError())
		}
		allImports.push(
			resolveImportPath(absolutePath, importPath, remappings, libs, sync).pipe(
				map((absolute) => ({
					updated: absolute,
					absolute,
					original: importPath,
				})),
			),
		)
	}
	return all(allImports)
}
