import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

const solc = createRequire(import.meta.url)(workerData.solcPath)

parentPort?.on('message', ({ id, input }) => {
	try {
		parentPort?.postMessage({ id, output: solc.compile(input) })
	} catch (error) {
		parentPort?.postMessage({ id, error: String(error) })
	}
})
