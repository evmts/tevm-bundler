import { solcCompile } from '@tevm/solc'

/** Use the same outputs for synchronous and asynchronous builds sharing one cache.
 * @param {import('@tevm/solc').SolcInputDescription['sources']} sources
 * @param {boolean} includeAst
 * @param {boolean} includeBytecode
 * @param {boolean} [includeSourceMaps]
 * @returns {import('@tevm/solc').SolcInputDescription}
 */
export const createSolcInput = (sources, includeAst, includeBytecode, includeSourceMaps = includeAst) => {
	/** @type {import('@tevm/solc').SolcOutputSelection[string]['*']} */
	const outputs = ['abi', 'userdoc']
	if (includeBytecode) outputs.push('evm.bytecode.object', 'evm.deployedBytecode.object')
	if (includeSourceMaps) outputs.push('evm.deployedBytecode.sourceMap', 'evm.bytecode.sourceMap')
	if (includeAst) outputs.push('metadata')
	return {
		language: 'Solidity',
		sources,
		settings: {
			outputSelection: {
				'*': {
					'*': outputs,
					...(includeAst ? { '': ['ast'] } : {}),
				},
			},
		},
	}
}

/**
 * AST consumers use source maps even without bytecode. Generating the maps can
 * hit solc's stack limit, so retry without them only if bytecode is optional.
 * @param {import('@tevm/solc').Solc} solc
 * @param {import('@tevm/solc').SolcInputDescription['sources']} sources
 * @param {boolean} includeAst
 * @param {boolean} includeBytecode
 */
export function compileEntry(solc, sources, includeAst, includeBytecode) {
	const input = createSolcInput(sources, includeAst, includeBytecode)
	const output = solcCompile(solc, input)
	if (
		includeAst &&
		!includeBytecode &&
		output.errors?.some(
			({ severity, type, message }) =>
				severity === 'error' && type === 'CompilerError' && message.includes('Stack too deep'),
		)
	) {
		const fallback = createSolcInput(sources, true, false, false)
		return { input: fallback, output: solcCompile(solc, fallback) }
	}
	return { input, output }
}
