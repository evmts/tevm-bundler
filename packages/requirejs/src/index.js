/**
 * @module @tevm/requirejs-plugin
 *
 * Load Solidity contracts as named exports with RequireJS in Node.js.
 * Register the runtime and an instance of the plugin before requesting a resource.
 *
 * @example
 * ```javascript
 * const requirejs = require('requirejs')
 * const { requirejsPluginTevm } = require('@tevm/requirejs-plugin')
 * const runtime = require('@tevm/contract')
 *
 * requirejs.config({ baseUrl: __dirname })
 * requirejs.define('@tevm/contract', [], () => runtime)
 * requirejs.define('tevm-sol', [], () => requirejsPluginTevm())
 *
 * requirejs(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => {
 *   console.log(Counter.name, Counter.read.count().functionName)
 * })
 * ```
 */

/**
 * Re-exports for advanced usage if needed
 */
export { requirejsFileAccessObject } from './requirejsFileAccessObject.js'
export { requirejsPluginTevm } from './requirejsPluginTevm.js'
