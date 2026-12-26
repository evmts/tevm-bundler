/** Use the same outputs for synchronous and asynchronous builds sharing one cache.
 * @param {import('@tevm/solc').SolcInputDescription['sources']} sources
 * @param {boolean} includeAst
 * @param {boolean} includeBytecode
 * @returns {import('@tevm/solc').SolcInputDescription}
 */
export const createSolcInput = (sources, includeAst, includeBytecode) => {
	/**
	 * @type {['evm.bytecode.object', 'evm.deployedBytecode.object']}
	 */
	const evmBytecode = ['evm.bytecode.object', 'evm.deployedBytecode.object']
	return {
		language: 'Solidity',
		sources,
		settings: {
			outputSelection: {
				'*': {
					'*': [
						'abi',
						'userdoc',
						...(includeBytecode ? evmBytecode : []),
						...(includeAst
							? /** @type {['evm.deployedBytecode.sourceMap', 'evm.bytecode.sourceMap', 'metadata']}*/ ([
									'evm.deployedBytecode.sourceMap', // Source map for deployed code
									'evm.bytecode.sourceMap', // Source map for creation code
									'metadata', // Additional metadata for debugging
								])
							: []),
					],
					...(includeAst ? { '': ['ast'] } : {}),
				},
			},
		},
	}
}
