import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * What the linker needs from a file tree. Paths are project-relative with `/` separators, and `''` is the root.
 * `kind`, `list` and `real` are synchronous. Only file contents may be fetched asynchronously.
 * @typedef {object} Host
 * @property {(path: string) => 'file' | 'dir' | undefined} kind
 * @property {(path: string) => string[]} list
 * @property {(path: string) => string | undefined} real Canonical path, or undefined when it is outside the project
 * @property {(path: string) => Promise<string>} read
 * @property {((path: string) => string) | undefined} [readSync]
 */

/**
 * Reads a project on disk. Nothing is scanned up front.
 * @param {string} root
 * @returns {Host & { root: string }}
 */
export const createFsHost = (root) => {
	const base = realpathSync(root)
	const absolute = (/** @type {string} */ p) => path.join(base, p)
	return {
		root: base,
		kind: (p) => {
			const stats = statSync(absolute(p), { throwIfNoEntry: false })
			if (!stats) return undefined
			if (stats.isDirectory()) return 'dir'
			return stats.isFile() ? 'file' : undefined
		},
		list: (p) => readdirSync(absolute(p)).sort(),
		real: (p) => {
			const relative = path.relative(base, realpathSync(absolute(p))).replaceAll('\\', '/')
			return relative === '..' || relative.startsWith('../') || path.isAbsolute(relative) ? undefined : relative
		},
		read: (p) => readFile(absolute(p), 'utf8'),
		readSync: (p) => readFileSync(absolute(p), 'utf8'),
	}
}

/**
 * Reads a project that is not on this machine: a manifest of `path -> sha256` plus a blob fetcher.
 * Contents are checked against the manifest, so a wrong blob is an error and never reaches the compiler.
 * @param {Record<string, string>} manifest
 * @param {(hash: string) => Promise<Uint8Array>} fetchBlob
 * @returns {Host}
 */
export const createSnapshotHost = (manifest, fetchBlob) => {
	const files = new Map(Object.entries(manifest))
	/** @type {Map<string, Set<string>>} */
	const dirs = new Map([['', new Set()]])
	for (const file of files.keys()) {
		const segments = file.split('/')
		let dir = ''
		for (const segment of segments) {
			const names = dirs.get(dir)
			if (names) names.add(segment)
			else dirs.set(dir, new Set([segment]))
			dir = dir === '' ? segment : `${dir}/${segment}`
		}
	}
	return {
		kind: (p) => (files.has(p) ? 'file' : dirs.has(p) ? 'dir' : undefined),
		list: (p) => [...(dirs.get(p) ?? [])].sort(),
		real: (p) => p,
		read: async (p) => {
			const expected = files.get(p)
			if (expected === undefined) throw new Error(`${p} is not in the snapshot`)
			const blob = await fetchBlob(expected)
			const actual = createHash('sha256').update(blob).digest('hex')
			if (actual !== expected)
				throw new Error(`Snapshot integrity failure for ${p}: expected ${expected}, got ${actual}`)
			return Buffer.from(blob).toString('utf8')
		},
	}
}
