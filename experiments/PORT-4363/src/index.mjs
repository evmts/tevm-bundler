import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { REASONS, ReferenceEngine } from './reference.mjs'
import { Snapshot } from './snapshot.mjs'

/**
 * @typedef {{ root: string, remappings: [string, string][], libs: string[], semantics: 'resolutions' | 'resolutions-rs', threads: number }} EngineConfig
 * @typedef {{ refresh(entries: readonly string[]): Snapshot }} Engine
 * @typedef {object} GraphOptions
 * @property {string} root Project root. Digests are relative to it.
 * @property {readonly string[]} [entries] Files or directories. Directories are searched for .sol files.
 * @property {Record<string, string> | readonly (readonly [string, string])[]} [remappings]
 * @property {readonly string[]} [libs]
 * @property {'resolutions' | 'resolutions-rs'} [semantics] Whose resolution rules to follow. They differ, see README.md.
 * @property {'auto' | 'native' | 'js'} [engine]
 * @property {number} [threads]
 */

const ADDON = '../native/solgraph.linux-x64.node'
/** @type {{ open(config: Uint8Array): object, refresh(handle: object, entries: Uint8Array): ArrayBuffer } | undefined} */
let addon

/** @param {readonly (string | number)[]} items Numbers become u32, strings a u32 length and UTF-8 bytes */
const encode = (items) => {
	const parts = items.flatMap((item) => {
		const text = typeof item === 'string' ? Buffer.from(item) : undefined
		const number = Buffer.alloc(4)
		number.writeUInt32LE(text ? text.length : /** @type {number} */ (item))
		return text ? [number, text] : [number]
	})
	return new Uint8Array(Buffer.concat(parts))
}

class NativeEngine {
	/** @param {EngineConfig} config */
	constructor(config) {
		addon ??= createRequire(import.meta.url)(process.env['SOLGRAPH_ADDON'] ?? ADDON)
		this.config = config
		/** @type {number | undefined} */
		this.baseline = undefined
		this.open()
	}

	open() {
		const { semantics, threads, root, remappings, libs } = this.config
		const mode = semantics === 'resolutions' ? 1 : 0
		this.handle = /** @type {NonNullable<typeof addon>} */ (addon).open(
			encode([mode, threads, root, remappings.length, ...remappings.flat(), libs.length, ...libs]),
		)
	}

	/** @param {readonly string[]} entries @returns {Snapshot} */
	refresh(entries) {
		const raw = /** @type {NonNullable<typeof addon>} */ (addon).refresh(
			/** @type {object} */ (this.handle),
			encode([entries.length, ...entries]),
		)
		const head = new Uint32Array(raw, 0, 16)
		const [
			generation,
			files,
			nentries,
			nedges,
			nproblems,
			reads,
			bytes,
			filesAt,
			edgesAt,
			entriesAt,
			problemsAt,
			digestsAt,
		] = /** @type {number[]} */ (Array.from(head))
		const [stringsAt, workers, kibibytes, changed] = /** @type {number[]} */ (Array.from(head.subarray(12)))
		const table = new Uint32Array(raw, filesAt, /** @type {number} */ (files) * 5)
		const edges = new Uint32Array(raw, edgesAt, nedges)
		const data = Buffer.from(raw)
		const at = (/** @type {number | undefined} */ i) => /** @type {number} */ (i)
		const text = (/** @type {number | undefined} */ start, /** @type {number | undefined} */ n) =>
			data.toString('utf8', at(stringsAt) + at(start), at(stringsAt) + at(start) + at(n))
		const pathOf = (/** @type {number} */ i) => text(table[i * 5], table[i * 5 + 1])
		const hashAt = (/** @type {number} */ i, /** @type {number} */ half) =>
			data.subarray(at(digestsAt) + i * 64 + half * 32, at(digestsAt) + i * 64 + half * 32 + 32)
		const rows = new Uint32Array(raw, problemsAt, at(nproblems) * 7)
		const problems = Array.from({ length: at(nproblems) }, (_, i) => {
			const [file, offset, code, errno, target, start, n] = /** @type {number[]} */ (
				Array.from(rows.subarray(i * 7, i * 7 + 7))
			)
			const reason = /** @type {import('./snapshot.mjs').Reason} */ (REASONS[at(code)])
			// biome-ignore format: one record
			return { importer: pathOf(at(file)), at: at(offset), reason, errno: at(errno), target: target === 0xffffffff ? undefined : pathOf(at(target)), specifier: text(start, n) }
		})
		const snapshot = new Snapshot({
			path: pathOf,
			entries: new Uint32Array(raw, entriesAt, nentries),
			edges: (i) =>
				edges.subarray(table[i * 5 + 2], at(table[i * 5 + 2]) + at(table[i * 5 + 3])).filter((t) => t !== 0x80000000),
			digest: (i) => (at(table[i * 5 + 4]) & 1 ? hashAt(i, 0) : undefined),
			content: (i) => (at(table[i * 5 + 4]) & 2 ? undefined : hashAt(i, 1)),
			problems,
			root: this.config.root,
			generation: at(generation),
			changed: at(changed),
			stats: { files: at(files), reads: at(reads), bytes: at(bytes), workers: at(workers) },
		})
		// Superseded imports stay in the handle's arena. A fresh handle is cheaper than tracking them.
		this.baseline ??= at(kibibytes)
		if (at(kibibytes) > this.baseline * 4 + 65536) {
			this.open()
			this.baseline = undefined
		}
		return snapshot
	}
}

/** @typedef {{ snapshot: Snapshot, affected: string[], engine: 'native' | 'js' }} Update */

export class Graph {
	/** @type {Map<string, string | undefined>} */
	#digests = new Map()
	/** @type {{ generation: number, entries: number } | undefined} */
	#last

	/** @param {GraphOptions} options */
	constructor(options) {
		const root = path.resolve(options.root)
		const absolute = (/** @type {string} */ p) => (path.isAbsolute(p) ? p : `${root}/${p}`)
		const { remappings = {}, libs = [], semantics = 'resolutions', engine = 'auto' } = options
		const pairs = /** @type {[string, string][]} */ (
			Array.isArray(remappings) ? remappings : Object.entries(remappings)
		)
		/** @type {EngineConfig} */
		const config = {
			root,
			remappings: pairs.map(([prefix, target]) => [prefix, absolute(target)]),
			libs: libs.map((lib) => path.resolve(root, lib)),
			semantics,
			threads: options.threads ?? Math.min(4, availableParallelism()),
		}
		this.entries = (options.entries ?? [root]).map((entry) => path.resolve(root, entry))
		/** @type {Engine} */
		this.engine = this.#load(config, engine)
		/** @type {'native' | 'js'} */
		this.kind = this.engine instanceof NativeEngine ? 'native' : 'js'
	}

	/** @param {EngineConfig} config @param {'auto' | 'native' | 'js'} engine @returns {Engine} */
	#load(config, engine) {
		if (engine === 'js') return new ReferenceEngine(config)
		try {
			return new NativeEngine(config)
		} catch (e) {
			if (engine === 'native') throw e
			this.fallback = e
			return new ReferenceEngine(config)
		}
	}

	/** Brings the graph below `entries` up to date with the disk. @param {readonly string[]} [entries] */
	refresh(entries = this.entries) {
		return this.engine.refresh(entries)
	}

	/**
	 * Refreshes the whole project and names the entries that must be compiled again: those whose closure
	 * changed since the last update, and those that cannot be proven unchanged because their closure is broken.
	 * @returns {Update}
	 */
	update() {
		const snapshot = this.refresh()
		const { generation, changed, entries, path: pathOf, digest: digestOf, problems } = snapshot.data
		const same = this.#last && changed <= this.#last.generation && generation > this.#last.generation
		/** @type {string[]} */
		const affected = []
		if (!same || entries.length !== this.#last?.entries || problems.length > 0) {
			/** @type {Map<string, string | undefined>} */
			const next = new Map()
			for (const i of Array.from(entries)) {
				const entry = pathOf(i)
				const digest = digestOf(i)?.toString('latin1')
				next.set(entry, digest)
				if (digest === undefined || digest !== this.#digests.get(entry)) affected.push(entry)
			}
			this.#digests = next
		}
		this.#last = { generation, entries: entries.length }
		return { snapshot, affected: affected.sort(), engine: this.kind }
	}
}

/** @param {GraphOptions} options */
export const openGraph = (options) => new Graph(options)
