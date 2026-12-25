import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'

/**
 * One long-lived solc. In worker mode the bundler's own thread stays free, and
 * the wasm instance starts warming up before the first contract is requested.
 *
 * @param {{ solcPath: string, worker: boolean }} options
 */
export const createSolcHost = ({ solcPath, worker: useWorker }) => {
	if (!useWorker) {
		const solc = createRequire(import.meta.url)(solcPath)
		return {
			compile: async (/** @type {object} */ input) => JSON.parse(solc.compile(JSON.stringify(input))),
			close: async () => {},
		}
	}
	/** @typedef {{ resolve: (value: any) => void, reject: (error: Error) => void }} Waiter */
	/** @type {{ thread: Worker, waiting: Map<number, Waiter> } | undefined} */
	let current
	let nextId = 0

	const start = () => {
		const thread = new Worker(new URL('./solcWorker.js', import.meta.url), { workerData: { solcPath } })
		/** @type {Map<number, Waiter>} */
		const waiting = new Map()
		const started = { thread, waiting }
		thread.unref()
		// A stopped compiler must fail its callers and be replaced, never hang a build.
		const fail = (/** @type {Error} */ error) => {
			if (current === started) current = undefined
			for (const { reject } of waiting.values()) reject(error)
			waiting.clear()
		}
		thread.on('error', fail)
		thread.on('exit', (code) => fail(new Error(`solc worker exited with code ${code}`)))
		thread.on('message', ({ id, output, error }) => {
			const waiter = waiting.get(id)
			waiting.delete(id)
			if (waiting.size === 0) thread.unref()
			if (error) waiter?.reject(new Error(error))
			else waiter?.resolve(JSON.parse(output))
		})
		return started
	}
	current = start()

	return {
		compile: (/** @type {object} */ input) => {
			current ??= start()
			const { thread, waiting } = current
			const id = nextId++
			const result = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }))
			thread.ref()
			thread.postMessage({ id, input: JSON.stringify(input) })
			return /** @type {Promise<any>} */ (result)
		},
		close: async () => {
			const closing = current
			current = undefined
			await closing?.thread.terminate()
		},
	}
}
