/**
 * Turns `.sol` files into modules: the front end answers at once, solc confirms afterwards on another thread.
 *
 * - `load` returns a module as soon as the front end is certain of its ABI and userdoc.
 * - When the front end abstains, or the caller needs bytecode, `load` runs the supplied solc pipeline instead.
 * - Every fast answer is queued for confirmation. `settled` resolves once solc has agreed with all of them and rejects
 *   with solc's own diagnostics if it did not, so a production build cannot finish on an unconfirmed answer.
 */
import { readFileSync, statSync } from 'node:fs'
import nodePath from 'node:path'
import { describe } from './abi.mjs'
import { Abstain } from './abstain.mjs'
import { emit } from './emit.mjs'
import { loadGraph, slash } from './graph.mjs'

/** @typedef {import('./emit.mjs').ModuleType} ModuleType */
/** @typedef {{ id: string, ok: boolean, message?: string }} Verdict */

/**
 * @typedef {object} EngineOptions
 * @property {(id: string, type: ModuleType) => Promise<{ code: string, files: string[] }>} fallback the solc pipeline
 * @property {{ confirm: (job: { id: string, sources: Record<string, string>, expected: string }) => Promise<Verdict>, close?: () => Promise<unknown> }} [confirmer]
 *   omit it to skip confirmation, which is only sensible when something else type-checks the contracts
 * @property {(verdict: Verdict) => void} [onVerdict]
 * @property {Record<string, string>} [remappings]
 * @property {readonly string[]} [libs]
 * @property {'tevm/contract' | '@tevm/contract'} [contractPackage]
 * @property {readonly [number, number, number]} [solcVersion]
 * @property {(path: string) => string} [read]
 * @property {(path: string) => boolean} [isFile]
 * @property {typeof nodePath.posix} [path]
 */

const isFileOnDisk = (/** @type {string} */ p) => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false

/** @param {EngineOptions} options */
export const createEngine = (options) => {
	const cache = new Map()
	const graphOptions = {
		read: options.read ?? ((/** @type {string} */ p) => readFileSync(p, 'utf8')),
		isFile: options.isFile ?? isFileOnDisk,
		remappings: options.remappings ?? {},
		libs: options.libs ?? [],
		path: options.path ?? nodePath,
		solcVersion: options.solcVersion ?? /** @type {const} */ ([0, 8, 39]),
		cache,
	}
	const contractPackage = options.contractPackage ?? '@tevm/contract'
	/** Latest confirmation per module; an edit replaces the entry, so an outdated failure does not outlive its cause. @type {Map<string, Promise<Verdict>>} */
	const pending = new Map()

	/**
	 * @param {string} id @param {ModuleType} [type]
	 * @returns {{ code: string, files: string[] } | { abstained: string }}
	 */
	const tryLoad = (id, type = 'mjs') => {
		if (id.endsWith('.s.sol')) return { abstained: 'bytecode requested' }
		try {
			const graph = loadGraph(id, graphOptions)
			const contracts = describe(graph)
			const code = emit(contracts, type, contractPackage)
			if (options.confirmer !== undefined) confirm(slash(id), graph, contracts)
			return { code, files: [...graph.files.keys()] }
		} catch (error) {
			// A missing or unreadable file is reported by the original pipeline in its own words.
			if (error instanceof Abstain || /** @type {any} */ (error)?.code !== undefined)
				return { abstained: /** @type {Error} */ (error).message }
			throw error
		}
	}

	/** @param {string} id @param {{ files: Map<string, any> }} graph @param {Record<string, unknown>} contracts */
	const confirm = (id, graph, contracts) => {
		const sources = Object.fromEntries([...graph.files].map(([name, file]) => [name, rewriteImports(file)]))
		const job = /** @type {NonNullable<EngineOptions['confirmer']>} */ (options.confirmer).confirm({
			id,
			sources,
			expected: JSON.stringify(contracts),
		})
		const verdict = job.catch((error) => ({ id, ok: false, message: `solc could not run: ${error.message}` }))
		pending.set(id, verdict)
		verdict.then((v) => {
			if (pending.get(id) === verdict) options.onVerdict?.(v)
		})
	}

	return {
		tryLoad,
		/** @param {string} id @param {ModuleType} [type] */
		load: async (id, type = 'mjs') => {
			const fast = tryLoad(id, type)
			if ('code' in fast) return { ...fast, via: /** @type {const} */ ('front end') }
			return { ...(await options.fallback(id, type)), via: /** @type {const} */ ('solc'), reason: fast.abstained }
		},
		/** Resolves when solc has confirmed every module served so far. @returns {Promise<Verdict[]>} */
		settled: async () => {
			const verdicts = await Promise.all(pending.values())
			const failed = verdicts.filter((v) => !v.ok)
			if (failed.length > 0) throw new Error(failed.map((v) => `${v.id}\n${v.message}`).join('\n\n'))
			return verdicts
		},
		close: async () => {
			await options.confirmer?.close?.()
		},
	}
}

/** solc gets absolute import paths, as @tevm/resolutions gives it. @param {any} file */
const rewriteImports = (file) => {
	const { src, tokens, imports } = file
	let out = ''
	let from = 0
	let next = 0
	for (let i = 0; i < tokens.n && next < imports.length; i++) {
		if (tokens.kind[i] !== 1 || src.slice(tokens.start[i], tokens.end[i]) !== 'import') continue
		while (tokens.kind[i] !== 3) i++
		out += `${src.slice(from, tokens.start[i])}${JSON.stringify(imports[next].target)}`
		from = tokens.end[i]
		next++
	}
	return out + src.slice(from)
}
