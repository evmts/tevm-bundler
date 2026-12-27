import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'

/**
 * Compile Solidity imports into named Tevm contract exports with Vite.
 * Set `solc` to an exact supported release or omit it to use the bundled
 * compiler. A `.sol` import provides the ABI. Use `.s.sol` for bytecode too.
 *
 * During development, Vite invalidates a Solidity module when its source
 * changes. Whether hot module replacement (HMR) updates the page in place
 * depends on how the importing application accepts updates.
 *
 * @type {(options?: {solc?: import('@tevm/solc').SolcVersions}) => import('vite').Plugin}
 *
 * @example
 * ```javascript
 * // vite.config.mjs
 * import { defineConfig } from 'vite'
 * import { vitePluginTevm } from '@tevm/vite-plugin'
 *
 * export default defineConfig({
 *   plugins: [vitePluginTevm({ solc: '0.8.39' })],
 * })
 * ```
 *
 * @example
 * For editor support, install the TypeScript plugin and add it to `tsconfig.json`.
 * ```json
 * {
 *   "compilerOptions": {
 *     "plugins": [{ "name": "@tevm/ts-plugin" }]
 *   }
 * }
 * ```
 *
 * @example
 * Import the contract by its Solidity name.
 * ```javascript
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.read.count().functionName)
 * ```
 *
 * @see {@link https://vite.dev/guide/api-plugin.html | Vite Plugin API}
 */
export const vitePluginTevm = createUnplugin(tevmUnplugin).vite
