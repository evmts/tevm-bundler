/**
 * Resolves Solidity imports to files with the rules of `@tevm/resolutions`: longest remapping
 * prefix, then relative path, then `node_modules` lookup, then `libs`.
 */
import { statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Unsupported } from './lexer.mjs'

/** @param {string} path */
const slashes = (path) => path.replace(/\\/g, '/')
/** @param {string} path */
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true

/**
 * @param {{ remappings?: Record<string, string>, libs?: string[] }} options
 * @returns {(from: string, specifier: string) => string}
 */
export const createResolver = ({ remappings = {}, libs = [] }) => {
	const prefixes = Object.keys(remappings).sort((a, b) => b.length - a.length)
	/** @type {Map<string, string>} */
	const packages = new Map()
	return (from, specifier) => {
		const prefix = prefixes.find((candidate) => specifier.startsWith(candidate))
		if (prefix !== undefined) {
			const target = slashes(/** @type {string} */ (remappings[prefix]))
			const path = slashes(resolve(`${target}${slashes(specifier.slice(prefix.length))}`))
			const root = slashes(resolve(target))
			// A file target may be extended by the rest of the specifier. A directory target may not be left.
			const inside = path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`)
			if (
				!inside &&
				(target.endsWith('/') || !path.startsWith(root) || /^[\\/]/.test(specifier.slice(prefix.length)))
			) {
				throw new Unsupported(`import ${specifier} escapes its remapping target`, from)
			}
			return path
		}
		if (specifier.startsWith('.')) return slashes(resolve(dirname(from), slashes(specifier)))
		const key = `${dirname(from)}\0${specifier}`
		const known = packages.get(key)
		if (known) return known
		for (let directory = dirname(from); ; directory = dirname(directory)) {
			const candidate = join(directory, 'node_modules', specifier)
			if (isFile(candidate)) return remember(packages, key, slashes(candidate))
			if (directory === dirname(directory)) break
		}
		for (const lib of libs) {
			const candidate = resolve(lib, specifier)
			if (isFile(candidate)) return remember(packages, key, slashes(candidate))
		}
		throw new Unsupported(`cannot resolve import ${specifier}`, from)
	}
}

/** @param {Map<string, string>} map @param {string} key @param {string} value */
const remember = (map, key, value) => {
	map.set(key, value)
	return value
}
