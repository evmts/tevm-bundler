// Finds every contract in solc output without loading it. An entry holds byte ranges, not values.

import { Reader } from './reader.mjs'

/**
 * @typedef {{ start: number, end: number }} Range
 * @typedef {null | { start: number, end: number, upper: boolean } | { literal: string }} Bytecode
 * @typedef {{ name: string, abi: Range | null, bytecode: Bytecode, deployedBytecode: Bytecode }} Entry
 */

const once = (reader, seen, key) => {
	if (seen.has(key)) reader.fail(`duplicate field ${JSON.stringify(key)}`)
	seen.add(key)
}

const readBytecode = (reader, required) => {
	if (reader.null()) return null
	const seen = new Set()
	let code = null
	reader.object((key) => {
		if (key !== 'object') return void reader.skip()
		once(reader, seen, key)
		code = reader.hex()
	})
	if (required && !seen.has('object')) reader.fail('bytecode has no object')
	return code
}

const readContract = (reader, name) => {
	const entry = { name, abi: null, bytecode: null, deployedBytecode: null }
	const seen = new Set()
	reader.object((key) => {
		if (key === 'abi') {
			once(reader, seen, key)
			if (!reader.null()) entry.abi = reader.skip()
		} else if (key === 'evm') {
			once(reader, seen, key)
			if (reader.null()) return
			const inner = new Set()
			reader.object((field) => {
				if (field !== 'bytecode' && field !== 'deployedBytecode') return void reader.skip()
				once(reader, inner, field)
				entry[field] = readBytecode(reader, field === 'bytecode')
			})
		} else {
			reader.skip()
		}
	})
	return entry
}

const readContractMap = (reader) => {
	const contracts = new Map()
	reader.object((name) => contracts.set(name, readContract(reader, name)))
	return contracts
}

/** Reads `{ [name]: contract }`, the input of generateRuntimeJs. */
export const readContracts = (source, windowBytes) => {
	const reader = new Reader(source, windowBytes)
	const contracts = readContractMap(reader)
	reader.end()
	return contracts
}

/**
 * Reads a whole project: solc standard JSON output or a Hardhat build-info file. Returns the contracts of
 * each source file. The entire input is scanned before this returns, so a truncated file is reported
 * before anything is generated from it.
 */
export const readProject = (source, windowBytes) => {
	const reader = new Reader(source, windowBytes)
	let files = null
	const contracts = () => {
		if (files !== null) reader.fail('more than one contracts section')
		files = new Map()
		reader.object((file) => files.set(file, readContractMap(reader)))
	}
	reader.object((key) => {
		if (key === 'contracts') contracts()
		else if (key === 'output' && reader.peek() === 0x7b) {
			reader.object((inner) => {
				if (inner === 'contracts') contracts()
				else reader.skip()
			})
		} else reader.skip()
	})
	reader.end()
	if (files === null) throw new Error('input has no contracts section; expected solc output or a build-info file')
	return files
}
