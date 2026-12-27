import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'

/** @type {typeof tevmUnplugin} */
const esbuildFactory = (options, meta) => ({
	...tevmUnplugin(options, meta),
	name: '@tevm/esbuild-plugin',
})

/**
 * Creates an esbuild plugin for Tevm that enables direct Solidity imports in JavaScript
 * and TypeScript code.
 *
 * This plugin integrates with esbuild to transform imports of .sol files into JavaScript
 * modules that export Tevm Contract instances. These instances include the contract's ABI,
 * bytecode, and type information, allowing you to interact with them in a type-safe way.
 *
 * @returns {import('esbuild').Plugin} An esbuild plugin that handles Solidity imports
 *
 * @example
 * #### Basic Configuration
 *
 * Bundle the Counter example from the package README.
 *
 * ```javascript
 * // build.mjs
 * import { esbuildPluginTevm } from '@tevm/esbuild-plugin'
 * import { build } from 'esbuild'
 *
 * await build({
 *   entryPoints: ['src/main.js'],
 *   bundle: true,
 *   platform: 'node',
 *   format: 'esm',
 *   external: ['@tevm/contract', 'tevm/contract'],
 *   outfile: 'dist/main.mjs',
 *   plugins: [esbuildPluginTevm()],
 * })
 * ```
 *
 * #### TypeScript Configuration
 *
 * For editor support, install `@tevm/ts-plugin` as a development dependency
 * and add it to `tsconfig.json`.
 *
 * ```json
 * {
 *   "compilerOptions": {
 *     "plugins": [{ "name": "@tevm/ts-plugin" }]
 *   }
 * }
 * ```
 *
 * #### Using Imported Contracts
 *
 * The plugin converts the Solidity import to a JavaScript module with a named
 * export for each contract. Read the ABI or prepare a call without connecting
 * to a network.
 *
 * ```javascript
 * // src/main.js
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.abi)
 * console.log(Counter.read.count().functionName)
 * ```
 *
 * #### Custom Configuration
 *
 * Customize the compiler in `tevm.config.json` in your project root.
 *
 * ```json
 * {
 *   "libs": ["lib"],
 *   "remappings": { "foo": "vendored/foo" },
 *   "cacheDir": ".tevm"
 * }
 * ```
 *
 * @see {@link https://tevm.sh/learn/solidity-imports | Tevm Solidity Import Documentation}
 * @see {@link https://esbuild.github.io/plugins/ | esbuild Plugins Documentation}
 */
export const esbuildPluginTevm = createUnplugin(esbuildFactory).esbuild
