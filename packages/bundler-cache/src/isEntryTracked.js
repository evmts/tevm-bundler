import { isAbsolute, resolve } from 'node:path'

/**
 * Non-absolute IDs may resolve through node_modules, so the resolved entry filename
 * cannot be inferred from the ID here. Record the project that resolved it instead.
 *
 * @param {string} entryModuleId
 * @param {string} cwd
 * @returns {string | undefined}
 * @internal
 */
export const getEntryProjectRoot = (entryModuleId, cwd) => (isAbsolute(entryModuleId) ? undefined : resolve(cwd))

/**
 * Checks that cache metadata was written for the module being read.
 *
 * Metadata lists its source files by absolute path. After a project directory is copied or moved
 * together with its cache, those paths still point at the original directory, so checking only the
 * listed files would validate the original sources and serve their artifacts for the copy.
 *
 * An older bare entry has no project root. Treat it as a miss and rebuild it once.
 *
 * @param {string} entryModuleId - Path to the Solidity file
 * @param {Record<string, unknown>} files - `files` of the parsed cache metadata
 * @param {string} cwd - Current project directory
 * @param {unknown} projectRoot - Project recorded when writing a non-absolute entry
 * @returns {boolean}
 * @internal
 */
export const isEntryTracked = (entryModuleId, files, cwd, projectRoot) => {
	const expectedRoot = getEntryProjectRoot(entryModuleId, cwd)
	return expectedRoot === undefined
		? Object.hasOwn(files, entryModuleId.replace(/\\/g, '/'))
		: projectRoot === expectedRoot
}
