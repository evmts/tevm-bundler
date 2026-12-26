import { isAbsolute, resolve } from 'node:path'

/**
 * @param {string} filePath
 * @returns {string}
 */
const formatPath = (filePath) => filePath.replace(/\\/g, '/')

/**
 * A bare package name has no local key. Resolve its installed location before reading the cache.
 * @param {string} modulePath
 * @param {string} basedir
 * @returns {string | undefined}
 */
export const resolveCacheKey = (modulePath, basedir) => {
	if (modulePath.startsWith('.') || isAbsolute(modulePath)) {
		return formatPath(resolve(basedir, modulePath))
	}
	// Leave invalid inputs to the compiler's existing Solidity validation.
	return modulePath.endsWith('.sol') ? undefined : modulePath
}
