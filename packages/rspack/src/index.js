/**
 * @module @tevm/rspack-plugin
 *
 * Compile Solidity imports with Rspack in Node.js. Each contract becomes
 * a named export with its ABI and helpers for constructing calls.
 *
 * @example
 * ```javascript
 * // rspack.config.mjs
 * import { rspackPluginTevm } from '@tevm/rspack-plugin'
 *
 * export default {
 *   mode: 'development',
 *   target: 'node',
 *   entry: './src/main.mjs',
 *   output: { filename: 'bundle.cjs' },
 *   plugins: [rspackPluginTevm()],
 * }
 * ```
 */
export { rspackPluginTevm } from './rspackPluginTevm.js'
