/**
 * `@tevm/solc` imports the WebAssembly compiler as soon as it is loaded, even when a cache hit or a native binary makes
 * it unnecessary. This hook leaves it out, which measures the effect of moving that import to its first use.
 * Requires Node.js 22.15 or later.
 */
import { registerHooks } from 'node:module'

registerHooks({
	resolve: (specifier, context, next) =>
		specifier === 'solc'
			? { url: 'data:text/javascript,export default {}', format: 'module', shortCircuit: true }
			: next(specifier, context),
})
