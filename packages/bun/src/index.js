/**
 * @module @tevm/bun-plugin
 *
 * This module provides a Bun plugin for enabling direct Solidity imports in
 * JavaScript and TypeScript. The plugin integrates with Bun's build system to
 * automatically compile Solidity contracts and transform them into fully-typed
 * Tevm Contract instances.
 *
 * @example
 * ```typescript
 * // plugins.ts
 * import { bunPluginTevm } from '@tevm/bun-plugin'
 * import { plugin } from 'bun'
 *
 * // Register the plugin with Bun
 * await plugin(bunPluginTevm({}))
 * ```
 *
 * Configure in bunfig.toml:
 * ```toml
 * preload = ["./plugins.ts"]
 * ```
 *
 * Once configured, you can import Solidity files directly:
 * ```typescript
 * // Deployment bytecode is only generated for files ending in .s.sol
 * import { Counter } from './contracts/Counter.s.sol'
 *
 * // Access contract metadata
 * console.log(Counter.abi)
 * console.log(Counter.bytecode)
 * ```
 */

export { file } from './bunFile.js'

/**
 * Re-exports for advanced usage if needed
 */
export { bunFileAccesObject } from './bunFileAccessObject.js'
export { bunPluginTevm } from './bunPluginTevm.js'
