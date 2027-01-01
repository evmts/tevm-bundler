/**
 * Generate the JavaScript runtime code for a Solidity contract.
 *
 * Same call as `generateRuntimeJs` from `@tevm/runtime-rs`. `contracts` may also be the parsed value,
 * which saves serializing solc output only to parse it again.
 */
export declare function generateRuntimeJs(
	contracts: string | Record<string, unknown> | Array<[name: string, contract: unknown]>,
	moduleType: string,
	includeBytecode: boolean,
	contractPackage: string,
): string
