/**
 * Runs solc on a worker thread and compares its ABI and userdoc with what the front end served.
 */
import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

const solc = createRequire(workerData.from)('solc')
const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort)

port.on('message', ({ n, id, sources, expected }) => {
	let message
	try {
		const output = JSON.parse(
			solc.compile(
				JSON.stringify({
					language: 'Solidity',
					sources: Object.fromEntries(Object.entries(sources).map(([name, content]) => [name, { content }])),
					settings: { outputSelection: { [id]: { '*': ['abi', 'userdoc'] } } },
				}),
			),
		)
		const errors = (output.errors ?? []).filter((/** @type {any} */ e) => e.severity === 'error')
		if (errors.length > 0) message = errors.map((/** @type {any} */ e) => e.formattedMessage).join('\n')
		else {
			const actual = JSON.stringify(
				Object.fromEntries(
					Object.entries(output.contracts?.[id] ?? {}).map(([name, c]) => [name, { abi: c.abi, userdoc: c.userdoc }]),
				),
			)
			if (actual !== expected)
				message = 'The front end and solc disagree about this file. This is a bug in the front end; solc is right.'
		}
	} catch (error) {
		message = `solc failed: ${error}`
	}
	port.postMessage({ n, verdict: { id, ok: message === undefined, message } })
})
