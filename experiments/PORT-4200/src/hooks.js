/**
 * Runs the repository's own sources without a build: `@tevm/<name>` resolves to `packages/<name>/src/index.js`,
 * so the "today" arm is the production compiler pipeline and not a re-implementation of it.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packages = fileURLToPath(new URL('../../../packages/', import.meta.url))

registerHooks({
	resolve(specifier, context, nextResolve) {
		const name = /^@tevm\/([a-z-]+)$/.exec(specifier)?.[1]
		const source = name && `${packages}${name}/src/index.js`
		if (source && existsSync(source)) return { url: pathToFileURL(source).href, shortCircuit: true }
		return nextResolve(specifier, context)
	},
})
