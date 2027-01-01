import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
export const PACKAGE = '@tevm/contract'

/** The candidate. */
export const resolved = require('../src/index.cjs').generateRuntimeJs

/**
 * Today's design: the Rust crate at the base commit. Point BASELINE_NODE at its `.node` file
 * (`cargo build --release` in `packages/runtime-rs`, then rename the cdylib).
 */
export const loadBaseline = () => {
	const file = process.env['BASELINE_NODE']
	if (!file) throw new Error('Set BASELINE_NODE to the built @tevm/runtime-rs .node file. See README.md.')
	const { generateRuntimeJs } = require(path.resolve(file))
	const raw = (contracts, ...rest) =>
		generateRuntimeJs(typeof contracts === 'string' ? contracts : JSON.stringify(contracts), ...rest)
	return Object.assign((contracts, kind, bytecode) => raw(contracts, kind, bytecode, PACKAGE), { raw })
}

const ARTIFACT_DIRECTORIES = [
	'@openzeppelin/contracts/build/contracts',
	'@uniswap/v2-core/build',
	'@uniswap/v3-core/artifacts',
	'@uniswap/v3-periphery/artifacts',
	'@safe-global/safe-contracts/build/artifacts/contracts',
	'@aave/core-v3/artifacts/contracts',
]

const jsonFiles = (directory) =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(directory, entry.name)
		if (entry.isDirectory()) return jsonFiles(file)
		return /\.json$/.test(entry.name) && !/\.dbg\.json$/.test(entry.name) ? [file] : []
	})

const hex = (value) =>
	String((typeof value === 'object' && value !== null ? value.object : value) ?? '').replace(/^0x/, '')

/** Real compiled contracts from pinned npm packages, first occurrence of each name. */
export const loadCorpus = () => {
	const corpus = {}
	for (const directory of ARTIFACT_DIRECTORIES) {
		const absolute = path.join(root, 'node_modules', directory)
		if (!existsSync(absolute)) throw new Error(`Missing ${directory}. Run the npm install from README.md.`)
		for (const file of jsonFiles(absolute).sort()) {
			const artifact = JSON.parse(readFileSync(file, 'utf8'))
			if (!Array.isArray(artifact.abi) || artifact.abi.length === 0) continue
			const name = artifact.contractName ?? path.basename(file, '.json')
			corpus[name] ??= {
				abi: artifact.abi,
				evm: {
					bytecode: { object: hex(artifact.bytecode ?? artifact.evm?.bytecode) },
					deployedBytecode: { object: hex(artifact.deployedBytecode ?? artifact.evm?.deployedBytecode) },
				},
			}
		}
	}
	return corpus
}

/** Compiles `contracts/<file>`, or `content` when given, with the pinned solc. */
export const compile = (file, content = readFileSync(path.join(root, 'contracts', file), 'utf8')) => {
	const outputSelection = {
		'*': {
			'*': ['abi', 'userdoc', 'devdoc', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'evm.methodIdentifiers'],
		},
	}
	const input = { language: 'Solidity', sources: { [file]: { content } }, settings: { outputSelection } }
	const output = JSON.parse(require('solc').compile(JSON.stringify(input)))
	const errors = (output.errors ?? []).filter(({ severity }) => severity === 'error')
	if (errors.length > 0) throw new Error(errors.map(({ formattedMessage }) => formattedMessage).join('\n'))
	return output.contracts[file]
}

/** A valid sample value for an ABI parameter: as TypeScript source and as the value itself. */
export const sample = (parameter) => {
	const array = /^(.*)\[(\d*)\]$/.exec(parameter.type)
	const list = (values) => ({
		source: `[${values.map((v) => v.source).join(', ')}]`,
		value: values.map((v) => v.value),
	})
	if (array)
		return list(new Array(array[2] === '' ? 1 : Number(array[2])).fill(sample({ ...parameter, type: array[1] })))
	if (parameter.type === 'tuple') {
		const fields = parameter.components.map((component) => [component.name, sample(component)])
		if (!fields.every(([name]) => name)) return list(fields.map(([, field]) => field))
		return {
			source: `{ ${fields.map(([name, field]) => `${JSON.stringify(name)}: ${field.source}`).join(', ')} }`,
			value: Object.fromEntries(fields.map(([name, field]) => [name, field.value])),
		}
	}
	if (parameter.type === 'bool') return { source: 'true', value: true }
	if (parameter.type === 'string') return { source: "'text'", value: 'text' }
	const integer = /^u?int(\d+)$/.exec(parameter.type)
	if (integer) return Number(integer[1]) <= 48 ? { source: '1', value: 1 } : { source: '1n', value: 1n }
	const bytes = /^bytes(\d+)$/.exec(parameter.type)
	const size = parameter.type === 'address' ? 20 : bytes ? Number(bytes[1]) : 3
	const value = `0x${'11'.repeat(size)}`
	return { source: `'${value}'`, value }
}

export const isRead = ({ stateMutability, constant }) =>
	stateMutability === undefined ? constant === true : stateMutability === 'view' || stateMutability === 'pure'
