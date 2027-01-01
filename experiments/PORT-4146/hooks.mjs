/**
 * Runs the workspace from source: `@tevm/*` resolves to `packages/*\/src/index.js`, so neither the
 * baseline nor the candidate needs a build. Third-party imports made by this experiment resolve
 * from `packages/base-bundler`, which already declares all of them.
 *
 * `@tevm/compiler` resolves to `compilerEntry.mjs`, the two functions base-bundler uses. The full
 * index also loads the shadow compiler and solc-typed-ast, so the baseline's start-up time here is
 * lower than in a published install.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = new URL('.', import.meta.url).href
const packages = new URL('../../packages/', import.meta.url)
const thirdPartyParent = new URL('base-bundler/package.json', packages).href

registerHooks({
	resolve(specifier, context, nextResolve) {
		const workspace = /^@tevm\/([a-z-]+)$/.exec(specifier)
		if (workspace?.[1] === 'compiler') return { url: new URL('compilerEntry.mjs', here).href, shortCircuit: true }
		if (workspace) {
			const url = new URL(`${workspace[1]}/src/index.js`, packages)
			if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true }
		}
		if (/^[a-z@]/.test(specifier) && !specifier.includes(':') && context.parentURL?.startsWith(here)) {
			return nextResolve(specifier, { ...context, parentURL: thirdPartyParent })
		}
		return nextResolve(specifier, context)
	},
})
