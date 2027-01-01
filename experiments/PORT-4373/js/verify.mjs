// Compiles everything once with the real compiler, off the main thread, and compares.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

const runNative = (/** @type {string} */ path, /** @type {string} */ input) =>
	new Promise((resolve, reject) => {
		const child = spawn(path, ['--standard-json'], { stdio: ['pipe', 'pipe', 'inherit'] })
		const chunks = []
		child.stdout.on('data', (chunk) => chunks.push(chunk))
		child.on('error', reject)
		child.stdin.on('error', () => {})
		child.on('close', () => resolve(Buffer.concat(chunks).toString()))
		child.stdin.end(input)
	})

const runWasm = (/** @type {string} */ solcModule, /** @type {string} */ input) =>
	new Promise((resolve, reject) => {
		const worker = new Worker(new URL(import.meta.url), { workerData: { solcModule, input } })
		worker.once('message', resolve)
		worker.once('error', reject)
	})

if (!isMainThread && workerData?.solcModule) {
	const solc = createRequire(import.meta.url)(workerData.solcModule)
	parentPort?.postMessage(solc.compile(workerData.input))
}

/** Compiler input for a set of `generate` results. */
export const solcInput = (results, source) => {
	const sources = {}
	const remappings = new Set()
	for (const { inputs, links } of Object.values(results)) {
		for (const path of inputs) sources[path] = { content: source(path) ?? '' }
		for (const [from, text, to] of links) remappings.add(`${from}:${text}=${to}`)
	}
	const select = Object.fromEntries(Object.keys(results).map((path) => [path, { '*': ['abi', 'userdoc'] }]))
	return { language: 'Solidity', sources, settings: { remappings: [...remappings], outputSelection: select } }
}

/**
 * @param {ReturnType<ReturnType<typeof import('./index.mjs').createSolface>['generate']>} results made with `format: 'json'`
 * @param {(path: string) => string | undefined} source
 * @param {{ solcPath?: string, solcModule?: string }} compiler a native solc, or the path of the `solc` npm package
 * @returns {Promise<{ errors: string[], warnings: string[], different: string[] }>}
 */
export const verify = async (results, source, { solcPath, solcModule }) => {
	const input = JSON.stringify(solcInput(results, source))
	const output = JSON.parse(await (solcPath ? runNative(solcPath, input) : runWasm(solcModule, input)))
	const messages = (/** @type {(severity: string) => boolean} */ keep) =>
		(output.errors ?? []).filter((e) => keep(e.severity)).map((e) => e.formattedMessage ?? e.message)
	const errors = messages((s) => s === 'error')
	const different = errors.length
		? []
		: Object.entries(results)
				.filter(([path, r]) => r.code !== undefined && r.code !== JSON.stringify(output.contracts?.[path] ?? {}))
				.map(([path]) => path)
	return { errors, warnings: messages((s) => s !== 'error'), different }
}
