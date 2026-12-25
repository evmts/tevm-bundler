import { readFileSync } from 'node:fs'

/**
 * @typedef {'unresolved' | 'unreadable' | 'escape' | 'statement' | 'specifier' | 'entry'} Reason
 * @typedef {{ importer: string, at: number, reason: Reason, errno: number, target: string | undefined, specifier: string }} RawProblem
 * @typedef {RawProblem & { line: number, column: number, message: string }} Problem
 * @typedef {{ files: number, reads: number, bytes: number, workers: number }} Stats
 *
 * What an engine reports. Files are numbered from 0 to `stats.files - 1`. `changed` is the last generation in
 * which the content or an import target of any of these files changed.
 * @typedef {{ path: (file: number) => string, edges: (file: number) => ArrayLike<number>,
 *   digest: (file: number) => Buffer | undefined, content: (file: number) => Buffer | undefined,
 *   entries: ArrayLike<number>, problems: RawProblem[], root: string, generation: number, changed: number,
 *   stats: Stats }} SnapshotData
 */

// biome-ignore format: a table
const ERRNO = /** @type {Record<number, string>} */ ({ 2: 'no such file', 13: 'permission denied', 20: 'not a directory', 21: 'is a directory', 22: 'not a regular file', 36: 'path too long', 40: 'too many symbolic links' })

/** The import graph as of one refresh. Closure digests are defined only for closures without any problem. */
export class Snapshot {
	/** @type {Map<string, number> | undefined} */
	#index

	/** @param {SnapshotData} data */
	constructor(data) {
		this.data = data
		this.stats = data.stats
	}

	/** @param {string} path */
	#find(path) {
		this.#index ??= new Map(Array.from({ length: this.stats.files }, (_, i) => [this.data.path(i), i]))
		return this.#index.get(path)
	}

	/** Entry files in path order. */
	get entries() {
		return Array.from(this.data.entries, this.data.path).sort()
	}

	/**
	 * A SHA-256 over everything the compiler would read for `path`: every source in its closure, every path
	 * relative to the project root, and what each import resolved to. Undefined if any of that is missing.
	 * @param {string} path
	 */
	digest(path) {
		const i = this.#find(path)
		return i === undefined ? undefined : this.data.digest(i)?.toString('hex')
	}

	/** SHA-256 of one file. @param {string} path */
	content(path) {
		const i = this.#find(path)
		return i === undefined ? undefined : this.data.content(i)?.toString('hex')
	}

	/** Every file `path` reaches, itself included, in path order. @param {string} path */
	closure(path) {
		const start = this.#find(path)
		if (start === undefined) return []
		const reached = new Set([start])
		for (const file of reached) for (const target of Array.from(this.data.edges(file))) reached.add(target)
		return Array.from(reached, (i) => this.data.path(i)).sort()
	}

	/** Direct imports of `path`, in source order. @param {string} path */
	imports(path) {
		const i = this.#find(path)
		return i === undefined ? [] : Array.from(this.data.edges(i), this.data.path)
	}

	/** Every broken import in the project, with the position of the import that is wrong. @returns {Problem[]} */
	get problems() {
		/** @type {Map<string, Buffer>} */
		const sources = new Map()
		const short = (/** @type {string} */ p) =>
			p.startsWith(`${this.data.root}/`) ? p.slice(this.data.root.length + 1) : p
		const located = this.data.problems.map((problem) => {
			const { importer, at, reason, errno, target, specifier } = problem
			if (!sources.has(importer)) sources.set(importer, reason === 'entry' ? Buffer.alloc(0) : readFileSync(importer))
			const before = /** @type {Buffer} */ (sources.get(importer))
				.subarray(0, at)
				.toString('utf8')
				.split(/\r\n|\r|\n/)
			const [line, column] = [before.length, /** @type {string} */ (before.at(-1)).length + 1]
			const cause = ERRNO[errno] ?? `errno ${errno}`
			const what = {
				unresolved: `cannot find "${specifier}" in node_modules, remappings, or libs`,
				unreadable: `cannot read "${specifier}" at ${short(target ?? '')}: ${cause}`,
				escape: `"${specifier}" leaves its remapping target`,
				statement: 'import statement without a path',
				specifier: `invalid import path ${JSON.stringify(specifier)}`,
				entry: `cannot read entry: ${cause}`,
			}[reason]
			return { ...problem, line, column, message: `${short(importer)}:${line}:${column}: ${what}` }
		})
		return located.sort((a, b) => (a.importer < b.importer ? -1 : a.importer > b.importer ? 1 : a.at - b.at))
	}
}
