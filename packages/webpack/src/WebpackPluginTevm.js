import { unplugin } from './unplugin.js'

/**
 * Internal implementation of the WebpackPlugin class.
 * This class simply returns the webpack plugin created by unplugin.
 */
class WebpackPlugin {
	/**
	 * Creates a new Webpack plugin instance
	 * @param {Parameters<typeof unplugin.webpack>[0]} options - Plugin options
	 */
	constructor(options) {
		// biome-ignore lint/correctness/noConstructorReturn: We intentionally return the plugin instance
		return unplugin.webpack(options)
	}
}

/**
 * Compile Solidity imports into named Tevm contract exports with Webpack.
 * Set `solc` to an exact release or omit it to use the bundled compiler.
 *
 * @type {import('./TevmWebpackConstructor.js').TevmWebpackPluginConstructor}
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
 *   plugins: [new WebpackPluginTevm({ solc: '0.8.39' })],
 * }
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
 * For a Counter with a public count variable, inspect the call descriptor
 * without deploying the contract or making a network request.
 * ```javascript
 * import { Counter } from './Counter.sol'
 *
 * console.log(Counter.name, Counter.read.count().functionName)
 * ```
 *
 * @see {@link https://tevm.sh/learn/solidity-imports | Tevm Solidity Import Documentation}
 * @see {@link https://webpack.js.org/concepts/plugins/ | Webpack Plugin System}
 */
export const WebpackPluginTevm = /** @type any*/ (WebpackPlugin)
