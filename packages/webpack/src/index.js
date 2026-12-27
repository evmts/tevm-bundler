/**
 * @module @tevm/webpack-plugin
 *
 * A module that provides a Webpack plugin for enabling direct Solidity imports
 * in JavaScript and TypeScript. This plugin integrates with Webpack to transform
 * imports of .sol files into JavaScript modules with fully typed Tevm Contract instances.
 *
 * @example
 * ```javascript
 * // webpack.config.cjs
 * const { WebpackPluginTevm } = require('@tevm/webpack-plugin')
 *
 * module.exports = {
 *   target: 'node',
 *   externalsType: 'commonjs',
 *   externals: ['@tevm/contract', 'tevm/contract'],
 *   entry: './src/main.mjs',
 *   plugins: [new WebpackPluginTevm()],
 * }
 * ```
 *
 * @example
 * ```javascript
 * // src/main.mjs
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.name, Counter.read.count().functionName)
 * ```
 */

export { WebpackPluginTevm } from './WebpackPluginTevm.js'

/** @typedef {import('./TevmWebpackConstructor.js').TevmWebpackPluginConstructor} WebpackPluginConstructor */
