/**
 * Hands confirmation jobs to a worker thread. The thread, and with it solc, starts on the first job that needs it.
 *
 * With `cacheDir`, a positive verdict is remembered under a hash of everything it depends on (solc version, every
 * source, the served answer). An unchanged project is then confirmed without starting solc at all. Failures are not stored.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import nodePath from 'node:path'
import { Worker } from 'node:worker_threads'

/** @typedef {{ id: string, sources: Record<string, string>, expected: string }} Job */
/** @typedef {import('./engine.mjs').Verdict} Verdict */

/** The only compiler whose output the front end has been compared with. */
export const MODELLED_SOLC = '0.8.39'

/** Version of the `solc` package that `from` can resolve, without starting it. @param {string} from @returns {string | null} */
export const installedSolc = (from) => {
	try {
		return createRequire(from)('solc/package.json').version
	} catch {
		return null
	}
}

/** @param {{ from: string, cacheDir?: string }} options `from`: file or directory that can resolve `solc` */
export const createConfirmer = ({ from, cacheDir }) => {
	/** @type {Worker | undefined} */
	let worker
	/** @type {Map<number, { resolve: (v: Verdict) => void, reject: (e: Error) => void }>} */
	const waiting = new Map()
	let n = 0
	/** @type {string | undefined} */
	let solcVersion

	/** @param {Job} job */
	const recordOf = (job) => {
		if (cacheDir === undefined) return undefined
		solcVersion ??= String(installedSolc(from))
		const hash = createHash('sha256').update(
			JSON.stringify([1, solcVersion, job.id, job.expected, Object.entries(job.sources).sort()]),
		)
		return nodePath.join(cacheDir, hash.digest('hex'))
	}

	const start = () => {
		const w = new Worker(new URL('./confirm-worker.mjs', import.meta.url), { workerData: { from }, execArgv: [] })
		const fail = (/** @type {Error} */ error) => {
			if (worker === w) worker = undefined
			for (const { reject } of waiting.values()) reject(error)
			waiting.clear()
		}
		w.on('message', (/** @type {{ n: number, verdict: Verdict }} */ m) => {
			waiting.get(m.n)?.resolve(m.verdict)
			waiting.delete(m.n)
			// An idle thread must not keep a finished build alive.
			if (waiting.size === 0) w.unref()
		})
		w.on('error', fail)
		w.on('exit', (code) => fail(new Error(`worker stopped with code ${code}`)))
		return w
	}

	return {
		/** @param {Job} job @returns {Promise<Verdict>} */
		confirm: async (job) => {
			const record = recordOf(job)
			if (record !== undefined && existsSync(record)) return { id: job.id, ok: true }
			/** @type {Verdict} */
			const verdict = await new Promise((resolve, reject) => {
				worker ??= start()
				worker.ref()
				waiting.set(++n, { resolve, reject })
				worker.postMessage({ n, ...job })
			})
			if (verdict.ok && record !== undefined) {
				mkdirSync(nodePath.dirname(record), { recursive: true })
				writeFileSync(record, '')
			}
			return verdict
		},
		close: async () => {
			await worker?.terminate()
		},
		/** Whether solc had to be started. */
		get started() {
			return n > 0
		},
	}
}
