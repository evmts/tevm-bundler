'use strict'
// Drop-in Solidity import graph. One package serves every platform: Linux arm64 and x64 use the
// embedded libc-free core, and everything else runs the same semantics in JavaScript.
const { closeSync, fstatSync, openSync, readFileSync, readSync } = require('node:fs')
const loadJavaScript = () => require('./graph.js') // on first use, because most runs never need it

// dlopen maps a truncated file without complaint and the process then dies of SIGBUS, which no
// try/catch can handle. The section table is the last thing in the file, so check that it is there.
const isComplete = (file) => {
	const header = Buffer.alloc(64)
	const descriptor = openSync(file)
	try {
		if (readSync(descriptor, header, 0, 64, 0) < 64) return false
		const end = header.readBigUInt64LE(40) + BigInt(header.readUInt16LE(58) * header.readUInt16LE(60))
		return BigInt(fstatSync(descriptor).size) >= end
	} finally {
		closeSync(descriptor)
	}
}

const loadNative = () => {
	if (process.env['TEVM_RESOLUTIONS_BACKEND'] === 'js') return { reason: 'disabled by TEVM_RESOLUTIONS_BACKEND' }
	if (process.platform !== 'linux' || (process.arch !== 'arm64' && process.arch !== 'x64')) {
		return { reason: `no native core for ${process.platform}-${process.arch}` }
	}
	try {
		const file = require.resolve(`./solgraph.linux-${process.arch}.node`)
		if (!isComplete(file)) return { reason: `${file} is truncated` }
		return { core: require(file) }
	} catch (error) {
		return { reason: error.message }
	}
}
const { core, reason } = loadNative()

/** Which implementation answers, and why the native one is absent. Report this instead of guessing. */
const backend = Object.freeze(core ? { name: 'native' } : { name: 'javascript', reason })

const bailNames = ['', 'entry', 'text', 'literal', 'specifier', 'resolve', 'read', 'pragma', 'remap', 'memory', 'napi']

/** Accepts a record or, like the current N-API package, a list of pairs whose first duplicate wins. */
const normalizeRemappings = (remappings) => {
	const record = Array.isArray(remappings) ? Object.fromEntries([...remappings].reverse()) : (remappings ?? {})
	return Object.keys(record)
		.sort((a, b) => b.length - a.length)
		.map((key) => [key, record[key]])
}

/**
 * An import graph that stays in memory. Every call re-validates each reachable file against the
 * file system, so a result never depends on how old the graph is, and only changed files are read.
 */
class Graph {
	#handle
	#config
	#settleMs
	#javascript
	#bails = {}

	/**
	 * `settleMs`: a file that changed this recently is read again on the next call, because a second
	 * edit within one timestamp tick is invisible. The default covers file systems with 2 s timestamps.
	 */
	constructor({ remappings, libs, cwd = process.cwd(), settleMs = 2100 } = {}) {
		this.#config = { remappings: normalizeRemappings(remappings), libs: [...(libs ?? [])], cwd }
		this.#settleMs = settleMs
		const { remappings: pairs, libs: directories } = this.#config
		this.#handle = core?.open(
			pairs.map(([key]) => key),
			pairs.map(([, value]) => value),
			directories,
			cwd,
			settleMs,
		)
	}

	/**
	 * @param {string} path Absolute path of the entry file
	 * @param {string} [code] Its source text. Read from disk when omitted.
	 * @param {Record<string, string> | Map<string, string>} [files] Unsaved buffers that replace files on disk
	 * @returns {Map<string, { id: string, rawCode: string, importedIds: string[], code: string }>}
	 */
	modules(path, code = readFileSync(path, 'utf8'), files) {
		if (typeof path !== 'string' || typeof code !== 'string') throw new TypeError('path and code must be strings')
		const overlay = files instanceof Map ? files : new Map(Object.entries(files ?? {}))
		const flat = this.#ask('graph', path, code, [...overlay.keys()], [...overlay.values()])
		if (!flat) {
			this.#javascript ??= new (loadJavaScript().JavaScriptGraph)(this.#config, this.#settleMs)
			return this.#javascript.build(path, code, overlay)
		}
		const modules = new Map()
		for (let i = 0; i < flat.length; i += 4) {
			modules.set(flat[i], { id: flat[i], rawCode: flat[i + 1], importedIds: flat[i + 3], code: flat[i + 2] })
		}
		return modules
	}

	/** @returns {{ original: string, absolute: string, updated: string }[]} */
	imports(path, code) {
		if (typeof path !== 'string' || typeof code !== 'string') throw new TypeError('path and code must be strings')
		const flat = this.#ask('imports', path, code)
		if (!flat) {
			const found = loadJavaScript().resolveImports(path, code, this.#config)
			return found.map(({ path: original, absolute }) => ({
				original,
				absolute,
				updated: absolute,
			}))
		}
		return Array.from({ length: flat.length / 2 }, (_, i) => ({
			original: flat[2 * i],
			absolute: flat[2 * i + 1],
			updated: flat[2 * i + 1],
		}))
	}

	/** Counters for tests and bug reports. `bails` counts inputs that the JavaScript path answered. */
	stats() {
		const [modules, nativeReads = 0, stats, kib] = this.#handle ? core.stats(this.#handle) : []
		const reads = nativeReads + (this.#javascript?.reads ?? 0)
		return { backend: backend.name, modules, reads, stats, kib, bails: { ...this.#bails } }
	}

	#ask(method, ...args) {
		if (!this.#handle) return undefined
		const answer = core[method](this.#handle, ...args)
		if (typeof answer !== 'number') return answer
		this.#bails[bailNames[answer]] = (this.#bails[bailNames[answer]] ?? 0) + 1
		return undefined
	}
}

const createGraph = (options) => new Graph(options)

// One-shot calls with the same configuration share a graph, so resolving every contract of a
// project reads each file once. Only the latest configuration is retained.
let shared
const graphFor = (remappings, libs) => {
	const cwd = process.cwd()
	const key = JSON.stringify([cwd, normalizeRemappings(remappings), libs])
	if (shared?.key !== key) shared = { key, graph: createGraph({ remappings, libs, cwd }) }
	return shared.graph
}

const moduleFactorySync = (path, code, remappings, libs, files) => graphFor(remappings, libs).modules(path, code, files)
const moduleFactory = async (path, code, remappings, libs, files) =>
	moduleFactorySync(path, code, remappings, libs, files)
const resolveImportsSync = (path, code, remappings, libs) => graphFor(remappings, libs).imports(path, code)
const resolveImports = async (path, code, remappings, libs) => resolveImportsSync(path, code, remappings, libs)

// Names and shapes of today's @tevm/resolutions-rs.
const moduleFactoryJs = async (path, code, remappings, libs) =>
	Object.fromEntries(moduleFactorySync(path, code, remappings, libs))
const resolveImportsJs = resolveImports

module.exports = {
	backend,
	createGraph,
	moduleFactory,
	moduleFactoryJs,
	moduleFactorySync,
	resolveImports,
	resolveImportsJs,
	resolveImportsSync,
}
