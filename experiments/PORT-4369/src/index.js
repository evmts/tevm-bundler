import { generateDeclarations } from './declarations.js'
import { generateModule } from './modules.js'

export { generateDeclarations, generateModule }

/**
 * Generates one contract module from solc artifacts.
 *
 * `ts`, `mjs` and `cjs` are text-identical to `@tevm/runtime`. `dts` exports the same
 * types, computed here instead of by the TypeScript checker.
 *
 * @param {Record<string, any>} artifacts
 * @param {'ts' | 'mjs' | 'cjs' | 'dts'} moduleType
 * @param {boolean} includeBytecode
 * @param {'tevm/contract' | '@tevm/contract'} contractPackage
 * @returns {string}
 */
export const generateContractModule = (artifacts, moduleType, includeBytecode, contractPackage) => {
	if (!artifacts || Object.keys(artifacts).length === 0) throw new Error('No artifacts provided to generateRuntime')
	if (contractPackage !== '@tevm/contract' && contractPackage !== 'tevm/contract') {
		throw new Error(`Invalid contract package: ${contractPackage}`)
	}
	switch (moduleType) {
		case 'dts':
			return generateDeclarations(artifacts, includeBytecode, contractPackage)
		case 'ts':
		case 'mjs':
		case 'cjs':
			return generateModule(artifacts, moduleType, includeBytecode, contractPackage)
		default:
			throw new Error(`Invalid module type: ${moduleType}`)
	}
}

/**
 * Same signature as the native export of `@tevm/runtime-rs`, on every platform that runs JavaScript.
 *
 * @param {string} contractsJson - A name-to-contract object, or an array of `[name, contract]` pairs
 * @param {string} moduleType
 * @param {boolean} includeBytecode
 * @param {string} contractPackage
 */
export const generateRuntimeJs = (contractsJson, moduleType, includeBytecode, contractPackage) => {
	const parsed = JSON.parse(contractsJson)
	return generateContractModule(
		Array.isArray(parsed) ? Object.fromEntries(parsed) : parsed,
		/** @type {any} */ (moduleType.toLowerCase()),
		includeBytecode,
		/** @type {any} */ (contractPackage),
	)
}
