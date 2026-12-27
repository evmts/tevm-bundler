import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'

/**
 * Creates a Rollup plugin that compiles Solidity imports into named Tevm
 * contract exports. Set `solc` to an exact compiler release or omit it to
 * use the bundled compiler.
 *
 * @type {(options?: {solc?: import('@tevm/solc').SolcVersions}) => import('rollup').Plugin}
 *
 * @example
 * ```javascript
 * // rollup.config.mjs
 * import { rollupPluginTevm } from '@tevm/rollup-plugin'
 *
 * export default {
 *   input: 'src/main.js',
 *   output: { file: 'dist/main.mjs', format: 'es' },
 *   external: ['@tevm/contract', 'tevm/contract'],
 *   plugins: [rollupPluginTevm({ solc: '0.8.39' })],
 * }
 * ```
 *
 * @example
 * Import a contract by name to access the ABI and call helpers.
 * ```javascript
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.read.count().functionName)
 * ```
 *
 * @example
 * For deployment bytecode, rename the file to `Counter.s.sol` and update the import.
 * ```javascript
 * import { Counter } from './Counter.s.sol'
 *
 * console.log(Counter.bytecode)
 * ```
 *
 * @see {@link https://rollupjs.org/plugin-development/ | Rollup plugin development}
 */
export const rollupPluginTevm = createUnplugin(tevmUnplugin).rollup
