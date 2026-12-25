'use strict'

const { basename, dirname, join, sep } = require('node:path')

/** @param {string} name */
const fold = (name) => name.normalize('NFC').toLowerCase()

/** @param {string} name */
const swapCase = (name) => name.replace(/[a-z]|[A-Z]/g, (c) => (c >= 'a' ? c.toUpperCase() : c.toLowerCase()))

/** @param {string} path */
function* ancestors(path) {
	for (let dir = path; ; dir = dirname(dir)) {
		yield dir
		if (dir === dirname(dir)) return
	}
}

/**
 * Whether the volume that holds `dir` opens a file under a different case, as APFS does by default.
 * Asks about the nearest name that has letters. For a mount point that is a name on the outer volume.
 * @param {typeof import('node:fs')} fs
 * @param {string} dir
 */
function ignoresCase(fs, dir) {
	for (const path of ancestors(dir)) {
		const swapped = join(dirname(path), swapCase(basename(path)))
		if (swapped === path) continue
		const real = fs.statSync(path, { throwIfNoEntry: false })
		if (!real) continue
		const other = fs.statSync(swapped, { throwIfNoEntry: false })
		return other !== undefined && other.ino === real.ino && other.dev === real.dev
	}
	return false
}

/**
 * What the disk says during one build. Every answer is remembered, so a build sees
 * one consistent state and asks once. A new build starts with a new instance.
 */
class Disk {
	/**
	 * @param {typeof import('node:fs')} fs
	 * @param {Map<string, string>} overlay unsaved sources
	 * @param {string[]} roots directories the caller named; their own spelling is not questioned
	 */
	constructor(fs, overlay, roots) {
		this.fs = fs
		this.overlay = overlay
		this.trusted = new Set(roots.flatMap((root) => [...ancestors(root)]))
		/** @type {Map<string, Map<string, string[]>>} */
		this.listings = new Map()
		/** @type {Map<string, string | undefined>} */
		this.spellings = new Map()
		/** @type {Map<string, string[]>} */
		this.packageDirs = new Map()
		/** @type {Map<string, string | undefined>} */
		this.reals = new Map()
	}

	/** @param {string} path */
	isFile(path) {
		return this.overlay.has(path) || this.fs.statSync(path, { throwIfNoEntry: false })?.isFile() === true
	}

	/**
	 * The path as the disk spells it, or undefined when no spelling of it exists.
	 * @param {string} path
	 * @returns {string | undefined}
	 */
	spelling(path) {
		if (this.trusted.has(path) || this.overlay.has(path)) return path
		if (this.spellings.has(path)) return this.spellings.get(path)
		const parent = this.spelling(dirname(path))
		const name = basename(path)
		const matches = parent === undefined ? [] : (this.#listing(parent).get(fold(name)) ?? [])
		const match = matches.includes(name) ? name : matches[0]
		const found = parent === undefined || match === undefined ? undefined : join(parent, match)
		this.spellings.set(path, found)
		return found
	}

	/** @param {string} dir */
	#listing(dir) {
		let listing = this.listings.get(dir)
		if (!listing) {
			listing = new Map()
			this.listings.set(dir, listing)
			for (const name of this.#readdir(dir)) {
				const key = fold(name)
				const names = listing.get(key)
				if (names) names.push(name)
				else listing.set(key, [name])
			}
		}
		return listing
	}

	/** @param {string} dir */
	#readdir(dir) {
		try {
			return this.fs.readdirSync(dir)
		} catch {
			return []
		}
	}

	/**
	 * The `node_modules` directories visible from `dir`, nearest first.
	 * @param {string} dir
	 * @returns {string[]}
	 */
	nodeModules(dir) {
		let found = this.packageDirs.get(dir)
		if (!found) {
			const parent = dirname(dir)
			const own = join(dir, 'node_modules')
			const usable =
				basename(dir) !== 'node_modules' && this.fs.statSync(own, { throwIfNoEntry: false })?.isDirectory() === true
			found = [...(usable ? [own] : []), ...(parent === dir ? [] : this.nodeModules(parent))]
			this.packageDirs.set(dir, found)
		}
		return found
	}

	/**
	 * The path with links followed, or undefined when a link leads nowhere.
	 * Names that do not exist yet are kept, so a missing file still has an answer.
	 * @param {string} path
	 * @returns {string | undefined}
	 */
	real(path) {
		if (this.reals.has(path)) return this.reals.get(path)
		const parent = dirname(path)
		/** @type {string | undefined} */
		let found = path
		if (parent !== path) {
			if (this.fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) found = this.#follow(path)
			else {
				const realParent = this.real(parent)
				found = realParent === undefined ? undefined : join(realParent, basename(path))
			}
		}
		this.reals.set(path, found)
		return found
	}

	/** @param {string} link */
	#follow(link) {
		try {
			return this.fs.realpathSync(link)
		} catch {
			return undefined
		}
	}

	/**
	 * Whether `path`, a normalized path below `root`, still is below it once links are followed.
	 * @param {string} root
	 * @param {string} path
	 */
	contains(root, path) {
		const realRoot = this.real(root)
		const realPath = this.real(path)
		if (realRoot === undefined || realPath === undefined) return false
		return realPath === realRoot || realPath.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)
	}
}

module.exports = { Disk, ignoresCase }
