/**
 * @module @tevm/esbuild-plugin
 *
 * A module that provides an esbuild plugin for enabling direct Solidity imports
 * in JavaScript and TypeScript. This plugin allows you to import Solidity contracts
 * directly as if they were JavaScript modules, with full type information when used
 * with the TypeScript plugin.
 *
 * @example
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
 * Import the contract from the package README in your entry point.
 * ```javascript
 * // src/main.js
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.abi)
 * console.log(Counter.bytecode)
 * ```
 */

export { esbuildPluginTevm } from './esbuildPluginTevm.js'
