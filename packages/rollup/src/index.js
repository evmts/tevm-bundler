/**
 * @module @tevm/rollup-plugin
 *
 * Compile Solidity imports during a Rollup build. Each contract becomes
 * a named export with an ABI and helpers for constructing calls.
 *
 * @example
 * ```javascript
 * // rollup.config.mjs
 * import { defineConfig } from 'rollup'
 * import { rollupPluginTevm } from '@tevm/rollup-plugin'
 *
 * export default defineConfig({
 *   input: 'src/main.js',
 *   output: { file: 'dist/main.mjs', format: 'es' },
 *   external: ['@tevm/contract', 'tevm/contract'],
 *   plugins: [rollupPluginTevm()],
 * })
 * ```
 */

export { rollupPluginTevm } from './rollupPluginTevm.js'
