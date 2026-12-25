'use strict'

// Maps an import path to a file path. POSIX paths only: this prototype targets macOS.

const EXTENSIONS = ['.js', '.json', '.node']

class ResolveError extends Error {
	constructor(contextPath, importPath, reason) {
		super(`Could not resolve ${JSON.stringify(importPath)} from ${contextPath}: ${reason}`)
		this.name = 'ResolveError'
		this.contextPath = contextPath
		this.importPath = importPath
	}
}

// Appends the segments of `path` to `segments`. `..` never climbs past the start.
const walk = (segments, path) => {
	for (const part of path.split('/')) {
		if (part === '..') segments.pop()
		else if (part !== '' && part !== '.') segments.push(part)
	}
	return segments
}

const joinNormalized = (directory, path) =>
	(directory.charCodeAt(0) === 47 ? '/' : '') + walk(walk([], directory), path).join('/')

const join = (directory, path) =>
	directory === '' || directory.endsWith('/') ? directory + path : `${directory}/${path}`

// The directory part of a path, or undefined once there is no parent left.
const parentOf = (path) => {
	let end = path.length
	while (end > 1 && path.charCodeAt(end - 1) === 47) end--
	if (end === 0 || (end === 1 && path.charCodeAt(0) === 47)) return undefined
	let slash = path.lastIndexOf('/', end - 1)
	if (slash === -1) return ''
	while (slash > 0 && path.charCodeAt(slash - 1) === 47) slash--
	return slash === 0 ? '/' : path.slice(0, slash)
}

// Two spellings of a path that name the same entry share a key: `/a//b/./c/` and `/a/b/c`.
const pathKey = (path) => {
	if (!path.includes('//') && !path.includes('/.') && !path.endsWith('/') && !path.startsWith('./')) return path
	const parts = path.split('/').filter((part, i) => part !== '' && (part !== '.' || (i === 0 && path[0] !== '/')))
	return (path[0] === '/' ? '/' : '') + parts.join('/')
}

// Longest prefix first. The sort is stable, so the first of two equal prefixes wins.
const normalizeRemappings = (remappings) => {
	if (remappings === undefined || remappings === null) return []
	const pairs = Array.isArray(remappings) ? remappings : Object.entries(remappings)
	for (const pair of pairs) {
		if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
			throw new TypeError('remappings must be [prefix, target] string pairs or a record of strings')
		}
	}
	return pairs.map(([prefix, target]) => [prefix, target]).sort((a, b) => b[0].length - a[0].length)
}

const normalizeLibs = (libs) => {
	if (libs === undefined || libs === null) return []
	if (!Array.isArray(libs) || libs.some((lib) => typeof lib !== 'string')) {
		throw new TypeError('libs must be an array of strings')
	}
	return libs
}

/**
 * Resolves imports for one graph walk. Filesystem answers are remembered for the lifetime of the
 * instance only, so a new walk always sees files that appeared or moved since the last one.
 */
class PathResolver {
	constructor(fs, remappings, libs) {
		this.fs = fs
		this.remappings = remappings
		this.libs = libs
		this.kinds = new Map()
		this.packages = new Map()
		this.targets = new Map()
		this.confined = new Set()
	}

	kind(path) {
		let kind = this.kinds.get(path)
		if (kind === undefined) {
			kind = 0
			try {
				const stats = this.fs.statSync(path, { throwIfNoEntry: false })
				if (stats) kind = stats.isFile() ? 1 : stats.isDirectory() ? 2 : 3
			} catch {}
			this.kinds.set(path, kind)
		}
		return kind
	}

	// The directory that relative imports in `contextPath` are resolved from.
	directoryOf(contextPath) {
		if (this.kind(contextPath) > 1) return contextPath
		const parent = parentOf(contextPath)
		return parent === undefined ? contextPath : parent
	}

	// `realpath.native` asks the OS, which on macOS also restores the on-disk letter case.
	real(path) {
		return this.fs.realpathSync.native(path === '' ? '.' : path)
	}

	resolve(contextPath, directory, importPath) {
		if (importPath.includes('\0')) throw new ResolveError(contextPath, importPath, 'the path contains NUL')
		if (/^\.\.?(?:\/|$)/.test(importPath)) return joinNormalized(directory, importPath)
		for (const [prefix, target] of this.remappings) {
			if (importPath.startsWith(prefix)) {
				return this.remapped(contextPath, importPath, target, importPath.slice(prefix.length))
			}
		}
		const found = this.packageFile(importPath, directory)
		if (found !== undefined) return found
		for (const lib of this.libs) {
			const inLib = this.fileOrDirectory(join(lib, `./${importPath}`))
			if (inLib !== undefined) return this.real(inLib)
			const inPackages = this.packageFile(importPath, lib)
			if (inPackages !== undefined) return inPackages
		}
		throw new ResolveError(contextPath, importPath, 'no such file. Check remappings and libs')
	}

	remapped(contextPath, importPath, target, rest) {
		const suffix = []
		for (const part of rest.replace(/^[/\\]+/, '').split('/')) {
			if (part === '' || part === '.') continue
			if (part !== '..') suffix.push(part)
			else if (suffix.pop() === undefined) {
				throw new ResolveError(contextPath, importPath, `the path leaves its remapping target ${target}`)
			}
		}
		const path = join(target, suffix.join('/'))
		if (!this.confined.has(path)) {
			this.confine(contextPath, importPath, target, suffix)
			this.confined.add(path)
		}
		return path
	}

	// Rejects a symlink below a remapping target that leads outside it, even if the file is missing.
	confine(contextPath, importPath, target, suffix) {
		let root = this.targets.get(target)
		if (root === undefined) {
			try {
				root = this.real(target)
			} catch (error) {
				if (error.code !== 'ENOENT') throw new ResolveError(contextPath, importPath, error.message)
				root = null
			}
			this.targets.set(target, root)
		}
		if (root === null) return
		for (let length = suffix.length; length > 0; length--) {
			const path = join(target, suffix.slice(0, length).join('/'))
			let real
			try {
				real = this.real(path)
			} catch (error) {
				if (error.code === 'ENOENT' && !this.isSymlink(path)) continue
				throw new ResolveError(contextPath, importPath, error.message)
			}
			if (real === root || real.startsWith(root === '/' ? root : `${root}/`)) return
			throw new ResolveError(contextPath, importPath, `the path leaves its remapping target ${target}`)
		}
	}

	isSymlink(path) {
		try {
			return this.fs.lstatSync(path).isSymbolicLink()
		} catch {
			return false
		}
	}

	// Node-style lookup: an absolute path, or `node_modules` in each parent directory.
	packageFile(importPath, directory) {
		if (importPath.startsWith('/')) {
			const found = this.fileOrDirectory(importPath)
			return found === undefined ? undefined : this.real(found)
		}
		const key = `${directory}\0${importPath}`
		if (this.packages.has(key)) return this.packages.get(key)
		let found
		for (let at = directory; at !== undefined && found === undefined; at = parentOf(at)) {
			const packages = join(at, 'node_modules')
			if (this.kind(packages) === 2) found = this.fileOrDirectory(join(packages, importPath))
		}
		if (found !== undefined) found = this.real(found)
		this.packages.set(key, found)
		return found
	}

	fileOrDirectory(path, depth = 0) {
		const file = ['', ...EXTENSIONS].map((extension) => path + extension).find((name) => this.kind(name) === 1)
		if (file !== undefined) return file
		const manifest = join(path, 'package.json')
		// `main` can point back at its own directory, so the depth is bounded.
		if (depth < 32 && this.kind(manifest) === 1) {
			let main
			try {
				main = JSON.parse(this.fs.readFileSync(manifest, 'utf8')).main
			} catch {}
			if (typeof main === 'string') {
				const found = this.fileOrDirectory(main.startsWith('/') ? main : join(path, main), depth + 1)
				if (found !== undefined) return found
			}
		}
		return EXTENSIONS.map((extension) => join(path, `index${extension}`)).find((name) => this.kind(name) === 1)
	}
}

module.exports = { PathResolver, ResolveError, normalizeLibs, normalizeRemappings, parentOf, pathKey }
