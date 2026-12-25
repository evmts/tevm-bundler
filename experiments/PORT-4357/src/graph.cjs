'use strict'

const { isUtf8 } = require('node:buffer')
const nodeFs = require('node:fs')
const { dirname, isAbsolute, join, resolve } = require('node:path')
const { Disk, ignoresCase } = require('./disk.cjs')
const { decodeLiteral, rewriteImports, scanImports } = require('./scan.cjs')

/** A file changed this recently can change again without moving its timestamps. */
const TIMESTAMP_SLACK_MS = 50

/**
 * @typedef {{ id: string, code: string, rawCode: string, importedIds: string[] }} Module
 * @typedef {{ importer: string, specifier: string, resolved: string, actual: string }} Alias
 *   An import that only a case-insensitive or normalization-insensitive volume accepts
 * @typedef {{ kind: 'path', path: string } | { kind: 'mapped', path: string, root: string } | { kind: 'package' }} Target
 * @typedef {{ size: number, ino: number, mtimeMs: number, ctimeMs: number, settled: boolean }} Stamp
 * @typedef {{ rawCode: string, spans: import('./scan.cjs').ImportSpan[], originals: string[], specifiers: string[], targets: Target[], stamp: Stamp | undefined, module: Module | undefined }} Source
 * @typedef {object} Options
 * @property {ReadonlyArray<readonly [string, string]>} [remappings] The longest matching prefix wins
 * @property {readonly string[]} [libs] Directories that hold packages
 * @property {'auto' | 'always' | 'off'} [spelling] When to compare imports with the names on disk.
 *   `auto` does so on volumes that ignore case, where a wrong name still opens.
 * @property {typeof import('node:fs')} [fs]
 */

class ImportGraphError extends Error {
	name = 'ImportGraphError'

	/** @param {string[]} problems */
	constructor(problems) {
		super(problems.join('\n'))
		this.problems = problems
	}
}

/** @param {unknown} error */
const reason = (error) => (error instanceof Error ? error.message : String(error))

/**
 * The import graph of one entry file, kept current as sources change.
 *
 * `build`, `refresh` and `update` all end in the same traversal, so an incremental
 * result is the result of a full build. What they skip is reading and scanning
 * files that did not change.
 */
class ImportGraph {
	/** @type {Map<string, Module>} */
	modules = new Map()
	/** @type {Alias[]} */
	aliases = []
	/** @type {Map<string, Source>} */
	#sources = new Map()
	/** @type {Map<string, string>} */
	#overlay = new Map()
	/** @type {string | undefined} */
	#entry
	/** Whether `modules` is the result of the latest call. */
	#current = false
	/** Whether the latest check of the disk reached every file. */
	#checked = false

	/** @param {Options} [options] */
	constructor({ remappings = [], libs = [], spelling = 'auto', fs = nodeFs } = {}) {
		this.fs = fs
		// Sorting is stable, so the first of two identical prefixes wins.
		this.remappings = remappings
			.map(([prefix, target]) => /** @type {const} */ ([prefix, resolve(target)]))
			.sort(([a], [b]) => b.length - a.length)
		this.libs = libs.map((lib) => resolve(lib))
		this.spelling = spelling
	}

	/**
	 * Resolves everything reachable from `entry`.
	 * @param {string} entry
	 * @param {string} [code] unsaved source of the entry
	 */
	build(entry, code) {
		this.#entry = resolve(entry)
		this.#overlay.clear()
		this.#sources.clear()
		if (code !== undefined) this.#overlay.set(this.#entry, code)
		return this.#traverse(true)
	}

	/** Checks every file on disk and rebuilds what changed since the last call. */
	refresh() {
		return this.#traverse(true)
	}

	/**
	 * Replaces one source with an unsaved version, or returns to the one on disk for `undefined`.
	 * Other files are not checked: use `refresh` when they may have changed.
	 * @param {string} path
	 * @param {string | undefined} code
	 */
	update(path, code) {
		const id = resolve(path)
		const before = this.#sources.get(id)
		this.#sources.delete(id)
		if (code === undefined) this.#overlay.delete(id)
		else this.#overlay.set(id, code)

		const wasCurrent = this.#current
		this.#current = false
		const after = wasCurrent && before?.module && code !== undefined ? this.#source(id, false) : undefined
		if (!after || !before?.module || !sameList(after.specifiers, before.specifiers)) {
			// A check that stopped at an error left later files unread.
			return this.#traverse(!this.#checked)
		}

		// The same imports from the same file lead to the same modules, so only this module differs.
		if (after.rawCode === before.rawCode) after.module = before.module
		else after.module = toModule(id, after, before.module.importedIds)
		this.modules.set(id, after.module)
		this.#current = true
		return { changed: after.module === before.module ? [] : [id], removed: [] }
	}

	/**
	 * @param {boolean} validate compare known files with the disk before reusing them
	 * @returns {{ changed: string[], removed: string[] }}
	 */
	#traverse(validate) {
		const entry = this.#entry
		if (entry === undefined) throw new Error('Call build before refresh or update')
		this.#current = false
		if (validate) this.#checked = false
		const roots = [dirname(entry), ...this.remappings.map(([, target]) => target), ...this.libs]
		const disk = new Disk(this.fs, this.#overlay, roots)
		const compare =
			this.spelling === 'always' || (this.spelling === 'auto' && roots.some((r) => ignoresCase(this.fs, r)))
		// The caller's name for the entry stays its id, whatever the disk calls it.
		const entryOnDisk = compare ? disk.spelling(entry) : entry

		/** @type {Map<string, Module>} */
		const modules = new Map()
		/** @type {Alias[]} */
		const aliases = []
		const changed = []
		/** @type {Array<{ id: string, importer: string | undefined }>} */
		const queue = [{ id: entry, importer: undefined }]
		const seen = new Set([entry])
		for (const { id, importer } of queue) {
			const source = this.#load(id, importer, validate, disk)
			const importedIds = this.#resolveAll(id, source, disk).map((resolved, i) => {
				const actual = compare ? (disk.spelling(resolved) ?? resolved) : resolved
				if (actual === resolved) return resolved
				aliases.push({ importer: id, specifier: source.specifiers[i], resolved, actual })
				return actual === entryOnDisk ? entry : actual
			})
			if (!source.module || !sameList(source.module.importedIds, importedIds)) {
				source.module = toModule(id, source, importedIds)
			}
			modules.set(id, source.module)
			if (this.modules.get(id) !== source.module) changed.push(id)
			for (const imported of importedIds) {
				if (seen.has(imported)) continue
				seen.add(imported)
				queue.push({ id: imported, importer: id })
			}
		}

		const removed = [...this.modules.keys()].filter((id) => !modules.has(id))
		for (const id of this.#sources.keys()) if (!modules.has(id)) this.#sources.delete(id)
		this.modules = modules
		this.aliases = aliases
		this.#current = true
		if (validate) this.#checked = true
		return { changed, removed }
	}

	/**
	 * @param {string} id
	 * @param {string | undefined} importer
	 * @param {boolean} validate
	 * @param {Disk} disk
	 */
	#load(id, importer, validate, disk) {
		try {
			return this.#source(id, validate)
		} catch (error) {
			if (error instanceof ImportGraphError) throw error
			const from = importer === undefined ? '' : ` imported by ${importer}`
			const actual = disk.spelling(id)
			const hint = actual === undefined || actual === id ? '' : `. The file on disk is ${actual}`
			throw new ImportGraphError([`Could not read ${id}${from}: ${reason(error)}${hint}`])
		}
	}

	/**
	 * @param {string} id
	 * @param {boolean} validate
	 * @returns {Source}
	 */
	#source(id, validate) {
		const known = this.#sources.get(id)
		const unsaved = this.#overlay.get(id)
		if (known && (!validate || unsaved !== undefined)) return known

		// The stamp is taken first: a write between the two calls then looks like a change.
		const stamp = unsaved === undefined ? takeStamp(this.fs, id) : undefined
		if (known?.stamp?.settled && stamp && sameStamp(known.stamp, stamp)) return known
		const rawCode = unsaved ?? this.#read(id)
		if (known?.rawCode === rawCode) {
			known.stamp = stamp
			return known
		}
		const spans = scanImports(rawCode)
		const originals = spans.map(({ start, end }) => rawCode.slice(start, end))
		const specifiers = originals.map((raw) => {
			try {
				return decodeLiteral(raw)
			} catch (error) {
				throw new ImportGraphError([`${id}: ${reason(error)}`])
			}
		})
		const dir = dirname(id)
		const targets = specifiers.map((specifier) => this.#target(id, dir, specifier))
		const source = { rawCode, spans, originals, specifiers, targets, stamp, module: undefined }
		this.#sources.set(id, source)
		return source
	}

	/** @param {string} id */
	#read(id) {
		const bytes = this.fs.readFileSync(id)
		if (!isUtf8(bytes)) throw new Error('the file is not valid UTF-8')
		return bytes.toString('utf8')
	}

	/**
	 * The part of resolution that depends on text alone.
	 * @param {string} importer
	 * @param {string} dir
	 * @param {string} specifier
	 * @returns {Target}
	 */
	#target(importer, dir, specifier) {
		if (specifier === '' || specifier.includes('\0')) {
			throw new ImportGraphError([`${importer} has an import path that is empty or contains NUL`])
		}
		if (/^\.\.?(?:\/|$)/.test(specifier)) return { kind: 'path', path: resolve(dir, specifier) }
		const mapping = this.remappings.find(([prefix]) => specifier.startsWith(prefix))
		if (!mapping) return { kind: 'package' }
		const [prefix, root] = mapping
		/** @type {string[]} */
		const segments = []
		for (const segment of specifier.slice(prefix.length).split('/')) {
			if (segment === '' || segment === '.') continue
			if (segment !== '..') segments.push(segment)
			else if (segments.pop() === undefined) {
				throw new ImportGraphError([`Import ${specifier} in ${importer} leaves its remapping target ${root}`])
			}
		}
		return { kind: 'mapped', root, path: join(root, ...segments) }
	}

	/**
	 * The part of resolution that asks the disk, repeated for every build.
	 * @param {string} importer
	 * @param {Source} source
	 * @param {Disk} disk
	 */
	#resolveAll(importer, source, disk) {
		/** @type {string[]} */
		const problems = []
		const ids = source.targets.map((target, i) => {
			if (target.kind === 'path') return target.path
			const specifier = source.specifiers[i]
			if (target.kind === 'mapped') {
				if (!disk.contains(target.root, target.path)) {
					problems.push(`Import ${specifier} in ${importer} leaves its remapping target ${target.root}`)
				}
				return target.path
			}
			const found = this.#findPackageFile(dirname(importer), specifier, disk)
			if (found === undefined) problems.push(`Could not resolve import ${specifier} from ${importer}`)
			return found ?? specifier
		})
		if (problems.length > 0) throw new ImportGraphError(problems)
		return ids
	}

	/**
	 * @param {string} dir
	 * @param {string} specifier
	 * @param {Disk} disk
	 */
	#findPackageFile(dir, specifier, disk) {
		const places = isAbsolute(specifier)
			? ['/']
			: [disk.nodeModules(dir), ...this.libs.map((lib) => [lib, ...disk.nodeModules(lib)])].flat()
		for (const place of places) {
			const path = resolve(place, specifier)
			// Package managers link one copy into many places. The real path gives it one identity.
			if (disk.isFile(path)) return disk.real(path)
		}
		return undefined
	}

	/**
	 * The imports of one module, without reading the files they lead to.
	 * @param {string} path
	 * @param {string} code
	 * @param {Options} [options]
	 */
	static imports(path, code, options) {
		const graph = new ImportGraph(options)
		const id = resolve(path)
		graph.#overlay.set(id, code)
		const source = graph.#source(id, false)
		const ids = graph.#resolveAll(id, source, new Disk(graph.fs, graph.#overlay, [dirname(id)]))
		return ids.map((absolute, i) => ({ original: source.originals[i], absolute, updated: absolute }))
	}
}

/**
 * @param {string} id
 * @param {Source} source
 * @param {string[]} importedIds
 * @returns {Module}
 */
const toModule = (id, { rawCode, spans }, importedIds) => ({
	id,
	rawCode,
	code: rewriteImports(rawCode, spans, importedIds),
	importedIds,
})

/**
 * @param {string[]} a
 * @param {string[]} b
 */
const sameList = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])

/**
 * @param {typeof import('node:fs')} fs
 * @param {string} path
 * @returns {Stamp}
 */
function takeStamp(fs, path) {
	const now = Date.now()
	const { size, ino, mtimeMs, ctimeMs } = fs.statSync(path)
	return { size, ino, mtimeMs, ctimeMs, settled: Math.max(mtimeMs, ctimeMs) < now - TIMESTAMP_SLACK_MS }
}

/**
 * @param {Stamp} a
 * @param {Stamp} b
 */
const sameStamp = (a, b) => a.size === b.size && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs

module.exports = { ImportGraph, ImportGraphError }
