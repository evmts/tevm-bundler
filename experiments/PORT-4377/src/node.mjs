// File access for Node. The rest of the generator only needs a byte source and a byte sink.

import {
	closeSync,
	fstatSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { readContracts, readProject } from './contracts.mjs'
import { emitModule } from './emit.mjs'
import { outputPaths } from './paths.mjs'
import { bytesSource } from './reader.mjs'

const EXTENSION = { ts: '.ts', cjs: '.cjs', mjs: '.mjs', dts: '.d.ts' }

export const openSource = (path) => {
	const fd = openSync(path, 'r')
	return {
		size: fstatSync(fd).size,
		read: (position, target) => readSync(fd, target, 0, target.length, position),
		close: () => closeSync(fd),
	}
}

/** Same arguments and result as generateRuntimeJs in @tevm/runtime-rs, without a native binding. */
export const generateRuntimeJs = (contractsJson, moduleType, includeBytecode, contractPackage) => {
	const source = bytesSource(new TextEncoder().encode(contractsJson))
	const pieces = []
	const options = { format: moduleType.toLowerCase(), includeBytecode, contractPackage }
	emitModule(source, readContracts(source), options, (bytes) => pieces.push(Buffer.from(bytes)))
	return Buffer.concat(pieces).toString()
}

/** Writes through a temporary name, so a failed run never replaces a good module with a partial one. */
const writeModule = (path, emit) => {
	const partial = `${path}.partial`
	const fd = openSync(partial, 'w')
	let bytes = 0
	let complete = false
	try {
		emit((chunk) => {
			for (let at = 0; at < chunk.length; ) at += writeSync(fd, chunk, at)
			bytes += chunk.length
		})
		complete = true
	} finally {
		closeSync(fd)
		if (!complete) unlinkSync(partial)
	}
	renameSync(partial, path)
	return bytes
}

/**
 * Generates modules for a whole project from a solc output or build-info file. Every source file with
 * contracts gets one module per format, plus a manifest that maps source names to those modules.
 */
export const generateProject = (input, outDir, options = {}) => {
	const { formats = ['mjs', 'dts'], ...rest } = options
	const unknown = formats.filter((format) => !Object.hasOwn(EXTENSION, format))
	if (unknown.length > 0) throw new Error(`Invalid module type: ${unknown.join(', ')}`)
	const source = rest.source ?? openSource(input)
	try {
		const files = readProject(source, rest.windowBytes)
		const names = [...files.keys()].filter((name) => files.get(name).size > 0)
		const paths = outputPaths(names)
		// File metadata calls dominate small projects on Windows, so create each directory once.
		for (const directory of new Set([outDir, ...[...paths.values()].map((path) => dirname(join(outDir, path)))])) {
			mkdirSync(directory, { recursive: true })
		}
		const manifest = {}
		let contracts = 0
		let outputBytes = 0
		for (const name of names) {
			const modules = {}
			for (const format of formats) {
				const path = `${paths.get(name)}${EXTENSION[format]}`
				outputBytes += writeModule(join(outDir, path), (sink) =>
					emitModule(source, files.get(name), { ...rest, format }, sink),
				)
				modules[format] = path
			}
			contracts += files.get(name).size
			manifest[name] = { contracts: [...files.get(name).keys()], modules }
		}
		writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
		return { files: names.length, contracts, inputBytes: source.size, outputBytes }
	} finally {
		source.close?.()
	}
}
