/** Independent judges. None of them imports the candidate. */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { keccak256 } = require('js-sha3')

/** @param {string} hex */
const bytes = (hex) => Buffer.from(hex, 'hex')

/** EIP-1014 address, without checksum casing. All arguments are hex without `0x`. */
export const create2 = (/** @type {string} */ deployer, /** @type {string} */ salt, /** @type {string} */ initCode) =>
	`0x${keccak256(bytes(`ff${deployer}${salt}${keccak256(bytes(initCode))}`)).slice(-40)}`

/** Removes the CBOR metadata trailer, whose length is in the last two bytes of runtime code. */
export const stripMetadata = (/** @type {string} */ runtime) =>
	runtime.slice(0, runtime.length - (Number.parseInt(runtime.slice(-4), 16) + 2) * 2)

/**
 * What a source verifier does with a repository and a metadata file: match every source by keccak256 and
 * rebuild the compiler input from the metadata alone.
 * @param {string} metadataJson
 * @param {ReadonlyArray<string>} repositoryFiles Contents of the files in the user's repository
 */
export const rebuildFromRepository = (metadataJson, repositoryFiles) => {
	const metadata = JSON.parse(metadataJson)
	const byHash = new Map(repositoryFiles.map((content) => [`0x${keccak256(content)}`, content]))
	/** @type {string[]} */
	const missing = []
	/** @type {Record<string, { content: string }>} */
	const sources = {}
	for (const [name, { keccak256: hash }] of Object.entries(metadata.sources)) {
		const content = byHash.get(/** @type {string} */ (hash))
		if (content === undefined) missing.push(name)
		else sources[name] = { content }
	}
	const { compilationTarget, ...settings } = metadata.settings
	settings.remappings = settings.remappings.map((/** @type {string} */ r) => r.replace(/^:/, ''))
	settings.outputSelection = { '*': { '*': ['evm.deployedBytecode.object', 'evm.bytecode.object'] } }
	return { missing, target: compilationTarget, input: { language: 'Solidity', sources, settings } }
}

/** Every named function in an AST, with the name an editor would jump to. */
export const functions = (/** @type {any} */ ast) => {
	/** @type {Array<{ name: string, start: number }>} */
	const found = []
	const walk = (/** @type {any} */ node) => {
		if (node.nodeType === 'FunctionDefinition' && node.name) {
			found.push({ name: node.name, start: Number(node.src.split(':')[0]) })
		}
		for (const child of node.nodes ?? []) walk(child)
	}
	walk(ast)
	return found
}
