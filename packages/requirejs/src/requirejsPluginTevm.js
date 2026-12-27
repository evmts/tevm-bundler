import { bundler, getContractPath } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig, loadConfig } from '@tevm/config'
import { createSolc } from '@tevm/solc'
import { catchTag, logWarning, map, runSync } from 'effect/Effect'
import defaultSolc from 'solc'
import { requirejsFileAccessObject } from './requirejsFileAccessObject.js'

/**
 * Creates a RequireJS loader for Solidity files in Node.js. Register the
 * returned object under an AMD name, then prefix resource IDs with that
 * name and `!`. The callback receives a module keyed by contract name.
 * Only `.s.sol` resources request deployment bytecode.
 *
 * Each instance initializes its compiler and cache on the first load.
 * Concurrent loads share initialization. After an initialization failure,
 * the next load tries again. Load failures go to `onload.error`.
 *
 * @param {Object} [options={}] - Plugin configuration options
 * @param {import("@tevm/solc").SolcVersions} [options.solc] - Exact Solidity release. Defaults to the bundled release.
 * @returns A RequireJS loader with `load` and `normalize` methods.
 *
 * @example
 * ```javascript
 * const requirejs = require('requirejs')
 * const { requirejsPluginTevm } = require('@tevm/requirejs-plugin')
 * const runtime = require('@tevm/contract')
 *
 * requirejs.config({ baseUrl: __dirname })
 * requirejs.define('@tevm/contract', [], () => runtime)
 * requirejs.define('tevm-sol', [], () => requirejsPluginTevm({ solc: '0.8.39' }))
 *
 * requirejs(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => {
 *   console.log(Counter.name, Counter.read.count().functionName)
 * })
 * ```
 *
 * @example
 * To load an installed package with the same loader, map its scope relative to `baseUrl`.
 * ```javascript
 * requirejs.config({ paths: { '@openzeppelin': 'node_modules/@openzeppelin' } })
 * requirejs(['tevm-sol!@openzeppelin/contracts/token/ERC20/ERC20.sol'], ({ ERC20 }) => {
 *   console.log(ERC20.name, ERC20.read.name().functionName)
 * })
 * ```
 *
 * @see {@link https://requirejs.org/docs/plugins.html | RequireJS Loader Plugin API}
 */
export const requirejsPluginTevm = ({ solc } = {}) => {
	/** @type {Promise<ReturnType<typeof bundler>> | undefined} */
	let resolver

	const initialize = async () => {
		const config = runSync(
			loadConfig(process.cwd()).pipe(
				catchTag('FailedToReadConfigError', () =>
					logWarning('Unable to find tevm.config.json. Using default config.').pipe(map(() => defaultConfig)),
				),
			),
		)

		// Initialize cache and bundler
		const solcCache = createCache(config.cacheDir, requirejsFileAccessObject, process.cwd())
		const contractPackage = getContractPath(process.cwd())
		const versionedSolc =
			solc === undefined || solc === defaultSolc.version().split('+')[0] ? defaultSolc : await createSolc(solc)

		return bundler(config, console, requirejsFileAccessObject, versionedSolc, solcCache, contractPackage)
	}

	/**
	 * @param {string} contents
	 * @returns {string}
	 */
	const wrapCjsAsAmd = (contents) => `
define(['@tevm/contract'], function(tevmContract) {
  const module = { exports: {} };
  const exports = module.exports;
  const require = function(id) {
    if (id === '@tevm/contract' || id === 'tevm/contract') return tevmContract;
    throw new Error('Unsupported dependency in Tevm RequireJS module: ' + id);
  };
${contents}
  return module.exports;
});
`

	return {
		/**
		 * Normalizes the resource name for optimal caching and optimization.
		 * This is called by RequireJS to normalize module names before loading.
		 *
		 * @param {string} name - The resource name to normalize
		 * @param {(name: string) => string} normalize - RequireJS normalize function for resolving relative paths
		 * @returns {string} The normalized resource name
		 */
		normalize: (name, normalize) => {
			// Use RequireJS's built-in normalization for path resolution
			return normalize(name)
		},

		/**
		 * Loads a Solidity file and returns the compiled module code.
		 * This is the main method called by RequireJS when a module is requested.
		 *
		 * @param {string} name - The normalized resource name (path to .sol file)
		 * @param {{ toUrl: (path: string) => string }} req - RequireJS local require function with toUrl method
		 * @param {{ fromText: (text: string) => void, error: (err: Error) => void }} onload - Callback to call with the loaded value or error
		 * @param {unknown} _config - RequireJS configuration object (unused)
		 * @returns {Promise<void>}
		 */
		load: async (name, req, onload, _config) => {
			try {
				resolver ??= initialize().catch((error) => {
					resolver = undefined
					throw error
				})
				const moduleResolver = await resolver

				// Resolve the full path to the .sol file
				const fullPath = req.toUrl(name)

				// Check for pre-generated files (.sol.ts, .sol.js, etc.)
				const filePaths = [`${fullPath}.ts`, `${fullPath}.js`, `${fullPath}.mjs`, `${fullPath}.cjs`]
				const existsArr = await Promise.all(filePaths.map((filePath) => requirejsFileAccessObject.exists(filePath)))

				for (const [i, exists] of existsArr.entries()) {
					if (exists) {
						// If a pre-generated file exists, load it directly
						const contents = await requirejsFileAccessObject.readFile(/** @type {any} */ (filePaths[i]), 'utf8')
						// Use onload.fromText to evaluate the module code
						onload.fromText(contents)
						return
					}
				}

				// Determine if this is a script (.s.sol) file, which needs bytecode
				const resolveBytecode = fullPath.endsWith('.s.sol')

				// Compile the Solidity file
				const { code: contents } = await moduleResolver.resolveCjsModule(
					fullPath,
					process.cwd(),
					false, // Don't include AST
					resolveBytecode, // Include bytecode for script files
				)

				// Use onload.fromText to evaluate the compiled module code
				onload.fromText(wrapCjsAsAmd(contents))
			} catch (error) {
				// RequireJS error handling - call onload.error
				onload.error(error instanceof Error ? error : new Error(String(error)))
			}
		},
	}
}
