// Loads the one WebAssembly file and feeds it Solidity sources on demand.
import fs from 'node:fs'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const readFile = (path) => {
	const stat = fs.statSync(path, { throwIfNoEntry: false })
	return stat?.isFile() ? fs.readFileSync(path, 'utf8') : undefined
}
const stamp = (path) => {
	const stat = fs.statSync(path, { throwIfNoEntry: false })
	return stat?.isFile() ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : undefined
}

/**
 * @param {BufferSource} wasm contents of solface.wasm
 * @param {{ readFile?: (path: string) => string | undefined, stamp?: (path: string) => string | undefined }} [host]
 *   file access. Give both to run without a file system, for example in a browser.
 */
export const createSolface = (wasm, host = { readFile, stamp }) => {
	const module = new WebAssembly.Module(wasm)
	let core = new WebAssembly.Instance(module, {}).exports
	/** @type {Map<string, { stamp: string | undefined, source: string | undefined }>} */
	const files = new Map()

	const send = (/** @type {Uint8Array[]} */ ...parts) => {
		let at = core.buffer(parts.reduce((n, p) => n + p.length, 0))
		const memory = new Uint8Array(core.memory.buffer)
		for (const p of parts) {
			memory.set(p, at)
			at += p.length
		}
	}
	const receive = (/** @type {number} */ length) =>
		decoder.decode(new Uint8Array(core.memory.buffer, core.address(), length))
	const provide = (/** @type {string} */ path) => {
		const file = { stamp: host.stamp(path), source: host.readFile(path) }
		files.set(path, file)
		const name = encoder.encode(path)
		send(name, encoder.encode(file.source ?? ''))
		core.provide(name.length, file.source === undefined ? 0 : 1)
	}

	const run = (/** @type {string[]} */ options, /** @type {string[]} */ entries) => {
		for (const [path, file] of files) if (host.stamp(path) !== file.stamp) provide(path)
		send(encoder.encode([...options, ...entries.map((path) => `entry=${path}`)].join('\n')))
		const error = core.request()
		if (error) throw new Error(receive(error))
		for (;;) {
			const length = core.wanted()
			if (!length) break
			for (const path of receive(length).split('\n')) provide(path)
		}
		return JSON.parse(receive(core.run()))
	}
	/** A crash must cost speed only: start afresh, and leave the file at fault to the compiler. */
	const runSafely = (/** @type {string[]} */ options, /** @type {string[]} */ entries) => {
		if (!entries.length) return {}
		try {
			return run(options, entries)
		} catch (e) {
			if (!(e instanceof WebAssembly.RuntimeError)) throw e
			core = new WebAssembly.Instance(module, {}).exports
			files.clear()
			if (entries.length === 1)
				return { [entries[0]]: { reason: `internal error: ${e.message}`, inputs: [entries[0]], links: [] } }
			const half = entries.length >> 1
			return { ...runSafely(options, entries.slice(0, half)), ...runSafely(options, entries.slice(half)) }
		}
	}

	return {
		/** Source text of every file read so far. */
		source: (/** @type {string} */ path) => files.get(path)?.source,
		/**
		 * @param {string[]} entries absolute paths
		 * @param {{ format?: 'mjs' | 'cjs' | 'ts' | 'dts' | 'json', package?: string, solc?: string, pragma?: 'any',
		 *   remappings?: Record<string, string>, libs?: readonly string[] }} [options]
		 * @returns {Record<string, { code?: string, reason?: string, inputs: string[], links: [string, string, string][] }>}
		 *   `code`, or `reason` when only the compiler can decide
		 */
		generate(entries, { remappings = {}, libs = [], ...rest } = {}) {
			const lines = [
				...Object.entries(rest)
					.filter(([, v]) => v !== undefined)
					.map(([k, v]) => `${k}=${v}`),
				...Object.entries(remappings).map(([k, v]) => `remap=${k}=${v}`),
				...libs.map((dir) => `lib=${dir}`),
			]
			if ([...lines, ...entries].some((line) => /[\r\n]/.test(line)))
				throw new Error('A path or option contains a line break')
			const posix = entries.filter((path) => path.startsWith('/') && !/\\|\/\.{0,2}(\/|$)/.test(path))
			const other = entries.filter((path) => !posix.includes(path))
			const reason = 'not a normalized absolute POSIX path'
			return {
				...runSafely(lines, posix),
				...Object.fromEntries(other.map((path) => [path, { reason, inputs: [path], links: [] }])),
			}
		},
	}
}
