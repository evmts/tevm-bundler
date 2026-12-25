'use strict'

// A replacement for `@tevm/resolutions-rs` that has no native binary, so there is no platform
// package to install, no architecture to match and nothing for Rosetta 2 to translate.

const nodeFs = require('node:fs')
const { rewriteImports, scanImports } = require('./scan.cjs')
const { PathResolver, normalizeLibs, normalizeRemappings, parentOf, pathKey } = require('./resolve.cjs')

// How long a graph walk may hold the event loop before it yields.
const SLICE_MS = 5

class ModuleReadError extends Error {
	constructor(path, reason) {
		super(`Could not read ${path}: ${reason}`)
		this.name = 'ModuleReadError'
		this.path = path
	}
}

const failure = (action, error) => {
	const errors = Array.isArray(error) ? error : [error]
	const wrapped = new Error(`Failed to ${action}: ${errors.map((cause) => cause.message).join('; ')}`)
	wrapped.code = 'GenericFailure'
	wrapped.errors = errors
	return wrapped
}

const readSource = (fs, path) => {
	try {
		const text = fs.readFileSync(path, 'utf8')
		// Invalid UTF-8 decodes to U+FFFD, which a valid file can also contain. Only the bytes can tell.
		if (!text.includes('\ufffd') || Buffer.from(fs.readFileSync(path)).equals(Buffer.from(text))) return text
	} catch (error) {
		throw new ModuleReadError(path, error.message)
	}
	throw new ModuleReadError(path, 'the file is not valid UTF-8')
}

// Resolves every import of one file and reports all failures together.
const resolveAll = (resolver, contextPath, directory, imports) => {
	const resolved = []
	const errors = []
	for (const { path } of imports) {
		try {
			resolved.push(resolver.resolve(contextPath, directory, path))
		} catch (error) {
			errors.push(error)
		}
	}
	if (errors.length > 0) throw errors
	return resolved
}

const buildModule = (resolver, id, directory, rawCode) => {
	const imports = scanImports(rawCode)
	const importedIds = resolveAll(resolver, id, directory, imports)
	return { id, code: rewriteImports(rawCode, imports, importedIds), rawCode, importedIds }
}

// Walks the import graph breadth first, so the key order depends only on the sources.
function* walkGraph(resolver, filePath, code, read) {
	const modules = {}
	const scheduled = new Set([pathKey(filePath)])
	const queue = [filePath]
	for (let i = 0; i < queue.length; i++) {
		const id = queue[i]
		// The entry does not have to exist. Every other module is a file that is about to be read.
		modules[id] =
			i === 0
				? buildModule(resolver, id, resolver.directoryOf(id), code)
				: buildModule(resolver, id, parentOf(id), read(id))
		for (const imported of modules[id].importedIds) {
			const key = pathKey(imported)
			if (!scheduled.has(key)) {
				scheduled.add(key)
				queue.push(imported)
			}
		}
		yield
	}
	return modules
}

const runSync = (steps) => {
	for (;;) {
		const { done, value } = steps.next()
		if (done) return value
	}
}

const runInSlices = async (steps) => {
	let deadline = Date.now() + SLICE_MS
	for (;;) {
		const { done, value } = steps.next()
		if (done) return value
		if (Date.now() >= deadline) {
			await new Promise((resolve) => setImmediate(resolve))
			deadline = Date.now() + SLICE_MS
		}
	}
}

/**
 * Creates a resolver for one project configuration. Nothing is cached between calls, so a result
 * always reflects the files as they are now.
 * @param {{
 *   remappings?: [string, string][] | Record<string, string>,
 *   libs?: string[],
 *   overlay?: (path: string) => string | undefined, // unsaved editor buffers
 *   fs?: Partial<typeof import('fs')>, // a virtual filesystem
 * }} [options]
 */
const createResolver = (options = {}) => {
	const fs = { ...nodeFs, ...options.fs }
	const remappings = normalizeRemappings(options.remappings)
	const libs = normalizeLibs(options.libs)
	const { overlay = () => undefined } = options

	const start = (filePath, code) => {
		if (typeof filePath !== 'string') throw new TypeError('filePath must be a string')
		if (typeof code !== 'string') throw new TypeError('code must be a string')
		return new PathResolver(fs, remappings, libs)
	}
	const read = (path) => {
		const unsaved = overlay(path)
		return unsaved === undefined ? readSource(fs, path) : unsaved
	}

	return {
		moduleFactory: async (filePath, code) => {
			const resolver = start(filePath, code)
			try {
				return await runInSlices(walkGraph(resolver, filePath, code, read))
			} catch (error) {
				throw failure('create module factory', error)
			}
		},
		moduleFactorySync: (filePath, code) => {
			const resolver = start(filePath, code)
			try {
				return runSync(walkGraph(resolver, filePath, code, read))
			} catch (error) {
				throw failure('create module factory', error)
			}
		},
		resolveImports: async (filePath, code) => {
			const resolver = start(filePath, code)
			try {
				const imports = scanImports(code)
				const resolved = resolveAll(resolver, filePath, resolver.directoryOf(filePath), imports)
				return imports.map(({ original }, i) => ({ original, absolute: resolved[i], updated: resolved[i] }))
			} catch (error) {
				throw failure('resolve imports', error)
			}
		},
		processModule: async (filePath, code) => {
			const resolver = start(filePath, code)
			try {
				const module = buildModule(resolver, filePath, resolver.directoryOf(filePath), code)
				return { code: module.code, imported_ids: [...new Set(module.importedIds)] }
			} catch (error) {
				throw failure('process module', error)
			}
		},
	}
}

/** Same signature and result as `resolveImportsJs` in `@tevm/resolutions-rs`. */
const resolveImportsJs = async (filePath, code, remappings, libs) =>
	createResolver({ remappings, libs }).resolveImports(filePath, code)

/** Same signature and result as `moduleFactoryJs` in `@tevm/resolutions-rs`. */
const moduleFactoryJs = async (filePath, code, remappings, libs) =>
	createResolver({ remappings, libs }).moduleFactory(filePath, code)

// The `@tevm/resolutions-rs` README documents these two names, but the package never exported them.
const resolveImports = resolveImportsJs
const processModule = async (filePath, code, remappings, libs) =>
	createResolver({ remappings, libs }).processModule(filePath, code)

module.exports = { createResolver, moduleFactoryJs, processModule, resolveImports, resolveImportsJs }
