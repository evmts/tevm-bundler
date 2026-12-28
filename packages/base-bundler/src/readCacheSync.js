import { runSync } from 'effect/Effect'
import { hasCurrentImports } from './hasCurrentImports.js'

/**
 * @param {unknown} bytecode
 * @returns {boolean}
 */
const hasBytecodeObject = (bytecode) => {
	if (typeof bytecode === 'string') {
		return bytecode.length > 0
	}
	if (!bytecode || typeof bytecode !== 'object') {
		return false
	}
	const object = /** @type {{ object?: unknown }} */ (bytecode).object
	// solc emits an empty bytecode string for interfaces and abstract contracts.
	return typeof object === 'string'
}

/**
 * Reads Solidity compilation artifacts from the cache synchronously.
 * This function checks if cached artifacts exist and if they satisfy the requested
 * AST and bytecode inclusion requirements. Use this instead of the async version
 * when working in synchronous contexts (like TypeScript compiler plugins).
 *
 * @param {import('@tevm/compiler').Logger} logger - Logger for error reporting
 * @param {import('@tevm/bundler-cache').Cache} cache - Cache instance to read from
 * @param {string} modulePath - Path to the Solidity module
 * @param {boolean} includeAst - Whether to include AST in the result
 * @param {boolean} includeBytecode - Whether to include bytecode in the result
 * @param {string} [compileFingerprint] - Fingerprint of compiler/config inputs
 * @param {import('@tevm/config').ResolvedCompilerConfig} [config] - Current import resolution settings
 * @returns {ReturnType<import('@tevm/bundler-cache').Cache['readArtifactsSync']>} - The cached artifacts if found and valid, otherwise undefined
 * @throws {Error} - Doesn't throw, but logs errors and returns undefined on failure
 */
export const readCacheSync = (logger, cache, modulePath, includeAst, includeBytecode, compileFingerprint, config) => {
	try {
		const cachedArtifacts = cache.readArtifactsSync(modulePath, compileFingerprint)

		const isCachedAsts = () => cachedArtifacts?.asts && Object.keys(cachedArtifacts.asts).length > 0
		const isCachedBytecode = () =>
			Object.values(cachedArtifacts?.artifacts ?? {}).some(
				(artifact) => hasBytecodeObject(artifact.evm?.bytecode) || hasBytecodeObject(artifact.evm?.deployedBytecode),
			)

		if (!cachedArtifacts) {
			return undefined
		}
		if (includeAst && !isCachedAsts()) {
			return undefined
		}
		if (includeBytecode && !isCachedBytecode()) {
			return undefined
		}
		if (config && !runSync(hasCurrentImports(cachedArtifacts.modules, config, true))) {
			return undefined
		}
		return cachedArtifacts
	} catch (e) {
		logger.error(
			`there was an error in tevm plugin reading cache for ${modulePath}. Continuing without cache. This may hurt performance`,
		)
		logger.error(/** @type any */ (e))
		return undefined
	}
}
