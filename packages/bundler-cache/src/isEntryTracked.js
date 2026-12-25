import { isAbsolute } from 'node:path'

/**
 * Checks that cache metadata was written for the module being read.
 *
 * Metadata lists its source files by absolute path. After a project directory is copied or moved
 * together with its cache, those paths still point at the original directory, so checking only the
 * listed files would validate the original sources and serve their artifacts for the copy.
 *
 * Bare specifiers such as `pkg/Contract.sol` resolve through `node_modules` to a path that is not
 * known here, so they are accepted and rely on the per-file checks alone.
 *
 * @param {string} entryModuleId - Path to the Solidity file
 * @param {Record<string, unknown>} files - `files` of the parsed cache metadata
 * @returns {boolean}
 * @internal
 */
export const isEntryTracked = (entryModuleId, files) =>
	!isAbsolute(entryModuleId) || Object.hasOwn(files, entryModuleId.replace(/\\/g, '/'))
