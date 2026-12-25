import { parentPort } from 'node:worker_threads'
import { loadSolc } from './deps.mjs'

const solc = loadSolc()

parentPort.on('message', ({ id, sources, remappings }) => {
	const input = { language: 'Solidity', sources, settings: { remappings, outputSelection: { '*': { '*': [] } } } }
	const { errors = [] } = JSON.parse(solc.compile(JSON.stringify(input)))
	const buffers = new Map()
	const offset = (file, bytes) => {
		if (!buffers.has(file)) buffers.set(file, Buffer.from(sources[file].content))
		return buffers.get(file).subarray(0, bytes).toString().length
	}
	parentPort.postMessage({
		id,
		problems: errors
			.filter(({ sourceLocation }) => sourceLocation && sources[sourceLocation.file])
			.map(({ sourceLocation, severity, message, errorCode }) => ({
				file: sourceLocation.file,
				s: offset(sourceLocation.file, sourceLocation.start),
				e: offset(sourceLocation.file, sourceLocation.end),
				severity: severity === 'error' ? 1 : 2,
				message,
				code: errorCode,
			})),
	})
})
