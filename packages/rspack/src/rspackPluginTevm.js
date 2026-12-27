import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'

/**
 * Creates an Rspack plugin that turns Solidity imports into named Tevm
 * contracts. Set `solc` to an exact release or omit it to use the bundled
 * compiler. For deployment bytecode, use a file ending in `.s.sol` and
 * update its import to match.
 *
 * @type {import('../rspack.js').RspackPluginFactory}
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
 *   plugins: [rspackPluginTevm({ solc: '0.8.39' })],
 * }
 * ```
 *
 * @example
 * Import the contract by its Solidity name.
 * ```javascript
 * // src/main.mjs
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.read.count().functionName)
 * ```
 *
 * @example
 * In Rsbuild, add the plugin to the Rspack config.
 * ```typescript
 * // rsbuild.config.ts
 * import { defineConfig } from '@rsbuild/core'
 * import { rspackPluginTevm } from '@tevm/rspack-plugin'
 *
 * export default defineConfig({
 *   tools: {
 *     rspack: { plugins: [rspackPluginTevm()] },
 *   },
 * })
 * ```
 */
export const rspackPluginTevm = createUnplugin(tevmUnplugin).rspack
