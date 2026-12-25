/**
 * Runs a real compiler behind the user's back.
 *
 * The front end answers in milliseconds and this worker checks each answer later, so nothing
 * ships that a compiler has not accepted. The worker also reports ordinary compile errors, which
 * the front end does not look for. `solc` works, and so does Solar's `soljson.js`.
 */
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

/** @typedef {import('./index.mjs').Source} Source */
/** @typedef {import('./emit.mjs').Artifact} Artifact */
/**
 * @typedef {object} Verdict
 * @property {'confirmed' | 'reordered' | 'mismatch' | 'rejected'} status `reordered` means equal
 *   content in another order. Solar sorts overloads differently from solc.
 * @property {string[]} errors
 * @property {Artifact[]} [artifacts] what the compiler produced instead
 */

/** Text that ignores the order of object keys and ABI items. @param {any} value @returns {string} */
const canonical = (value) => {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
	if (!value || typeof value !== 'object') return JSON.stringify(value)
	const fields = Object.keys(value).sort()
	return `{${fields.map((key) => `${JSON.stringify(key)}:${key === 'abi' ? value.abi.map(canonical).sort() : canonical(value[key])}`)}}`
}
/** @param {Artifact[]} artifacts */
const unordered = (artifacts) => artifacts.map(canonical).sort().join()

/**
 * @param {any} compiler `solc`, or anything with its `compile(json)`
 * @param {string} entry
 * @param {Record<string, Source>} sources
 * @param {Artifact[] | undefined} artifacts
 * @returns {Verdict}
 */
export const check = (compiler, entry, sources, artifacts) => {
	// One exact remapping per import keeps source units under their real paths, so that
	// diagnostics point into the user's files.
	const remappings = []
	for (const [file, { imports }] of Object.entries(sources)) {
		for (const { specifier, target } of imports) {
			if (!specifier.startsWith('.')) remappings.push(`${file}:${specifier}=${target}`)
		}
	}
	const output = JSON.parse(
		compiler.compile(
			JSON.stringify({
				language: 'Solidity',
				sources: Object.fromEntries(Object.entries(sources).map(([file, { code }]) => [file, { content: code }])),
				settings: { remappings, outputSelection: { [entry]: { '*': ['abi', 'userdoc'] } } },
			}),
		),
	)
	const errors = (output.errors ?? [])
		.filter((/** @type {any} */ e) => e.severity === 'error')
		.map((/** @type {any} */ e) => e.formattedMessage)
	if (errors.length > 0) return { status: 'rejected', errors }
	const expected = Object.entries(output.contracts?.[entry] ?? {}).map(([contractName, { abi, userdoc }]) => ({
		contractName,
		abi,
		userdoc,
	}))
	if (JSON.stringify(expected) === JSON.stringify(artifacts)) return { status: 'confirmed', errors: [] }
	const same = artifacts !== undefined && unordered(expected) === unordered(artifacts)
	return { status: same ? 'reordered' : 'mismatch', errors: [], artifacts: expected }
}

/** @param {string} compilerPath module path of `solc`, or of Solar's `soljson.js` */
export const createVerifier = (compilerPath) => {
	const worker = new Worker(new URL(import.meta.url), { workerData: { compilerPath } })
	/** @type {Map<number, { resolve: (verdict: Verdict) => void, reject: (error: unknown) => void }>} */
	const pending = new Map()
	let next = 0
	const fail = (/** @type {unknown} */ error) => {
		for (const { reject } of pending.values()) reject(error)
		pending.clear()
	}
	worker.on('message', ({ id, verdict, error }) => {
		const waiting = pending.get(id)
		pending.delete(id)
		if (error) waiting?.reject(new Error(error))
		else waiting?.resolve(verdict)
	})
	worker.on('error', fail)
	worker.on('exit', (code) => fail(new Error(`verifier exited with code ${code}`)))
	return {
		/**
		 * @param {string} entry
		 * @param {Record<string, Source>} sources
		 * @param {Artifact[]} [artifacts]
		 * @returns {Promise<Verdict>}
		 */
		verify: (entry, sources, artifacts) =>
			new Promise((resolve, reject) => {
				const id = next++
				pending.set(id, { resolve, reject })
				worker.postMessage({ id, entry, sources, artifacts })
			}),
		close: () => worker.terminate(),
	}
}

if (!isMainThread && workerData?.compilerPath) {
	const { createRequire } = await import('node:module')
	const compiler = createRequire(import.meta.url)(workerData.compilerPath)
	parentPort?.on('message', ({ id, entry, sources, artifacts }) => {
		try {
			parentPort?.postMessage({ id, verdict: check(compiler, entry, sources, artifacts) })
		} catch (error) {
			parentPort?.postMessage({ id, error: String(error) })
		}
	})
}
