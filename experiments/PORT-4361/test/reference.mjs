// Loads the repository's own `@tevm/resolutions` source, which defines correct behaviour here.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'

// Use this experiment's pinned dependencies when the workspace itself is not installed.
registerHooks({
	resolve(specifier, context, next) {
		try {
			return next(specifier, context)
		} catch {
			return next(specifier, { ...context, parentURL: import.meta.url })
		}
	},
})
const { moduleFactory } = await import('../../../packages/resolutions/src/index.js')
const { resolveImports } = await import('../../../packages/resolutions/src/resolveImports.js')
const { runSync } = await import('effect/Effect')
const require = createRequire(import.meta.url)
const { JavaScriptGraph } = require('../graph.js')

export const experiment = require('../index.js')

/** Runs `run` and reduces the result to plain data: ordered modules, or the error a user sees. */
export const outcome = (run) => {
	try {
		return { modules: [...run().values()].map((value) => ({ ...value })) }
	} catch (error) {
		// `runSync` wraps the reference's error and prefixes its name.
		return { error: [error.name.replace('(FiberFailure) ', ''), error.message] }
	}
}

export const reference = (path, code, { remappings = {}, libs = [], files = {} } = {}) =>
	outcome(() => {
		const read = (file, encoding) => (Object.hasOwn(files, file) ? files[file] : readFileSync(file, encoding))
		return runSync(moduleFactory(path, code, remappings, libs, { readFileSync: read, existsSync }, true))
	})

export const referenceImports = (path, code, { remappings = {}, libs = [] } = {}) =>
	outcome(() => new Map(runSync(resolveImports(path, code, remappings, libs, true)).entries()))

export const javascript = (path, code, { remappings = {}, libs = [], files = {} } = {}) =>
	outcome(() => {
		const pairs = Object.keys(remappings).sort((a, b) => b.length - a.length)
		const config = { remappings: pairs.map((key) => [key, remappings[key]]), libs, cwd: process.cwd() }
		return new JavaScriptGraph(config, 0).build(path, code, new Map(Object.entries(files)))
	})

/** Deterministic random numbers, so a failing seed can be replayed. */
export const makeRandom = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x9e3779b9) >>> 0
		let z = state
		z = Math.imul(z ^ (z >>> 16), 0x21f0aaad)
		z = Math.imul(z ^ (z >>> 15), 0x735a2d97)
		return ((z ^ (z >>> 15)) >>> 0) / 2 ** 32
	}
	const below = (n) => Math.floor(next() * n)
	return { wild: 0.3, chance: (p) => next() < p, below, pick: (items) => items[below(items.length)] }
}
