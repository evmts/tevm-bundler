/**
 * File validation guarantees that the paths share one supported extension.
 * @param {readonly string[]} paths
 * @returns {import('@tevm/solc').SolcLanguage}
 */
export const fileLanguage = (paths) =>
	paths[0]?.endsWith('.json') ? 'SolidityAST' : paths[0]?.endsWith('.yul') ? 'Yul' : 'Solidity'
