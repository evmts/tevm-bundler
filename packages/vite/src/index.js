/**
 * @module @tevm/vite-plugin
 *
 * Compile Solidity imports during Vite development and production builds.
 * A contract named Counter becomes a named JavaScript export with an ABI
 * and helpers for constructing calls.
 *
 * @example
 * ```javascript
 * // vite.config.mjs
 * import { defineConfig } from 'vite'
 * import { vitePluginTevm } from '@tevm/vite-plugin'
 *
 * export default defineConfig({
 *   plugins: [vitePluginTevm()],
 * })
 * ```
 */

export { vitePluginTevm } from './vitePluginTevm.js'
