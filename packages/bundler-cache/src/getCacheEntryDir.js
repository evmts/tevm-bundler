import path from 'node:path'
import { cacheHash } from './cacheHash.js'

/**
 * Cache namespace that holds every entry module outside `cwd`.
 */
const externalNamespace = '__external__'

/**
 * First path segments that would alias {@link externalNamespace}: the namespace itself
 * and its already-escaped forms.
 */
const reservedFirstSegment = /^_*__external__$/

/**
 * Prefixes a reserved first segment with `_` so an in-workspace directory literally named
 * `__external__` can never share a cache directory with an out-of-workspace module.
 * The mapping is injective: `__external__` becomes `___external__`, which becomes `____external__`.
 * @param {string} relativeEntryPath - Entry path relative to `cwd`, without `..` segments
 * @returns {string}
 */
const escapeReservedFirstSegment = (relativeEntryPath) => {
	const separatorIndex = relativeEntryPath.indexOf(path.sep)
	const firstSegment = separatorIndex === -1 ? relativeEntryPath : relativeEntryPath.slice(0, separatorIndex)
	return reservedFirstSegment.test(firstSegment) ? `_${relativeEntryPath}` : relativeEntryPath
}

/**
 * Maps a Solidity module ID to its cache directory.
 *
 * Every result stays inside `cacheRoot`, and two different resolved module paths never share
 * a directory:
 * - a module inside `cwd` is stored at `<cacheRoot>/<path relative to cwd>`
 * - a module outside `cwd` is stored at `<cacheRoot>/__external__/<absolute path>`.
 *   Windows paths start with the drive letter or with `unc` followed by the server and share.
 *
 * `cacheRoot` is `<cwd>/<cacheDir>` for a relative `cacheDir` and
 * `<cacheDir>/__projects__/<hash(cwd)>` for an absolute one.
 *
 * @param {string} entryModuleId - Path to the Solidity file
 * @param {string} cwd - Current working directory
 * @param {string} cacheDir - Cache directory (relative to cwd, or absolute)
 * @returns {string} Absolute cache directory of the module
 * @internal
 */
export const getCacheEntryDir = (entryModuleId, cwd, cacheDir) => {
	const resolvedCwd = path.resolve(cwd)
	const cacheRoot = path.isAbsolute(cacheDir)
		? path.join(path.resolve(cacheDir), '__projects__', cacheHash(resolvedCwd).slice(0, 16))
		: path.resolve(cwd, cacheDir)
	const entryPath = path.resolve(cwd, entryModuleId)
	const relativeEntryPath = path.relative(resolvedCwd, entryPath)
	const isOutsideCwd =
		relativeEntryPath === '..' || relativeEntryPath.startsWith(`..${path.sep}`) || path.isAbsolute(relativeEntryPath)
	const normalizedEntryModuleId = isOutsideCwd
		? path.join(
				externalNamespace,
				entryPath
					.replace(/^([A-Za-z]):/, (_, drive) => drive.toUpperCase())
					.replace(/^\\\\/, 'unc\\')
					.split(path.sep)
					.filter(Boolean)
					.join(path.sep),
			)
		: escapeReservedFirstSegment(relativeEntryPath)

	return path.resolve(cacheRoot, normalizedEntryModuleId)
}
