import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'

/**
 * Array of possible contract package names to search for in the project
 * @type {readonly ['tevm/contract', '@tevm/contract']}
 */
const contractPackages = ['tevm/contract', '@tevm/contract']

/**
 * Detects which version of the contract package is installed in the project.
 * This function tries to resolve either 'tevm/contract' or '@tevm/contract'
 * from the given base path, and returns the first one it finds.
 *
 * @param {string} basePath - The base directory path to search from. Relative paths resolve from `process.cwd()`
 * @returns {'tevm/contract' | '@tevm/contract'} - The resolved contract package name
 * @remarks Logs a warning and falls back to `tevm/contract` when neither package is available.
 *
 * @example
 * ```javascript
 * import { getContractPath } from '@tevm/base-bundler'
 *
 * // Get the correct contract package for the current project
 * const contractPackage = getContractPath(process.cwd())
 * console.log(contractPackage) // 'tevm/contract' or '@tevm/contract'
 * ```
 */
export const getContractPath = (basePath) => {
	const directory = basePath.endsWith('/') ? basePath : `${basePath}/`
	const require = createRequire(
		isAbsolute(directory) || directory.startsWith('file:') ? directory : `${resolve(directory)}/`,
	)
	for (const contractPackage of contractPackages) {
		try {
			require.resolve(contractPackage)
			return contractPackage
		} catch (_e) {}
	}
	console.warn(
		`Could not find tevm/contract or @tevm/contract in ${basePath}. Please install it with \`npm i @tevm/contract\` \`pnpm i @tevm/contract\` or \`yarn add @tevm/contract\`
Falling back to attempting tevm/contract`,
	)
	return 'tevm/contract'
}
