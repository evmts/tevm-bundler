/**
 * Runs the repository's own pipeline from source, unbuilt.
 *
 * `@tevm/*` workspace packages resolve to `packages/<name>/src/index.js` of the tree this
 * experiment sits in (or `TEVM_REPO`), and third-party packages resolve from `DEPS_DIR`.
 * Only the measurement code imports this. The prototype in `src/` never does.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(process.env.TEVM_REPO ?? join(here, '../../..'))
export const depsDir = resolve(process.env.DEPS_DIR ?? join(here, '../node_modules/..'))

const depsParent = pathToFileURL(join(depsDir, 'noop.js')).href
const isBare = (/** @type {string} */ specifier) => !/^(\.|\/|node:|file:|data:)/.test(specifier)

registerHooks({
	resolve(specifier, context, nextResolve) {
		const local = /^@tevm\/([a-z-]+)$/.exec(specifier)
		if (local) {
			const entry = join(repoRoot, 'packages', `${local[1]}`, 'src/index.js')
			if (existsSync(entry)) return { url: pathToFileURL(entry).href, shortCircuit: true }
		}
		// Puts another compiler behind the pipeline, so that solc-js is not even loaded.
		if (specifier === 'solc' && process.env.SOLC_MODULE) {
			return { url: pathToFileURL(resolve(process.env.SOLC_MODULE)).href, shortCircuit: true }
		}
		if (isBare(specifier)) return nextResolve(specifier, { ...context, parentURL: depsParent })
		if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
			// The TypeScript build maps `./x.js` to `x.ts`. Node runs the TypeScript file directly.
			const target = new URL(specifier, context.parentURL)
			const typescript = new URL(target.href.replace(/\.js$/, '.ts'))
			if (target.protocol === 'file:' && !existsSync(target) && existsSync(typescript)) {
				return { url: typescript.href, shortCircuit: true }
			}
		}
		return nextResolve(specifier, context)
	},
})
