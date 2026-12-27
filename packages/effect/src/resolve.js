import { async as effectAsync, fail, succeed, suspend, try as trySync } from 'effect/Effect'
import resolve from 'resolve'

/**
 * @typedef {(importPath: string, options: import('resolve').SyncOpts & import('resolve').AsyncOpts) => import('effect/Effect').Effect<string, CouldNotResolveImportError, never>} ResolveSafe
 */

/**
 * Error raised when module resolution fails.
 */
export class CouldNotResolveImportError extends Error {
	/**
	 * @type {'CouldNotResolveImportError'}
	 */
	_tag = 'CouldNotResolveImportError'
	/**
	 * @type {'CouldNotResolveImportError'}
	 * @override
	 */
	name = 'CouldNotResolveImportError'
	/**
	 * @param {string} importPath
	 * @param {string} absolutePath
	 * @param {Error} cause
	 */
	constructor(importPath, absolutePath, cause) {
		super(`Could not resolve import ${importPath} from ${absolutePath}. Please check your remappings and libraries.`, {
			cause,
		})
	}
}

/**
 * Resolves a module synchronously, relative to the current working directory by default.
 * @type {ResolveSafe}
 * @example
 * ```ts
 * import { runSync } from 'effect/Effect'
 * import { resolveSync } from '@tevm/effect'
 *
 * console.log(runSync(resolveSync('node:path', {}))) // node:path
 * ```
 */
export const resolveSync = (importPath, options) =>
	suspend(() => {
		const basedir = options?.basedir ?? process.cwd()
		return trySync({
			try: () => resolve.sync(importPath, { ...options, basedir }),
			catch: (cause) => new CouldNotResolveImportError(importPath, basedir, /** @type {Error} */ (cause)),
		})
	})

/**
 * Resolves a module asynchronously, relative to the current working directory by default.
 * @type {ResolveSafe}
 * @example
 * ```ts
 * import { runPromise } from 'effect/Effect'
 * import { resolveAsync } from '@tevm/effect'
 *
 * console.log(await runPromise(resolveAsync('node:path', {}))) // node:path
 * ```
 */
export const resolveAsync = (importPath, options) => {
	return effectAsync((resume) => {
		const basedir = options?.basedir ?? process.cwd()
		resolve(importPath, { ...options, basedir }, (err, resolvedPath) => {
			if (err) {
				resume(fail(new CouldNotResolveImportError(importPath, basedir, err)))
			} else {
				resume(succeed(/** @type {string} */ (resolvedPath)))
			}
		})
	})
}
