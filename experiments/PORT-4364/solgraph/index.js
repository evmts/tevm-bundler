'use strict'

// There is nothing to select: the file has no libc dependency, so the same path is right for
// Alpine, Debian, distroless images and for a node_modules tree copied between them.
const native = require('./solgraph.linux-x64.node')

/** @param {ReadonlyArray<readonly [string, string]> | Record<string, string> | null | undefined} remappings */
const flat = (remappings) => (Array.isArray(remappings) ? remappings : Object.entries(remappings ?? {})).flat()

const resolveImports = (filePath, code, remappings, libs) => {
	const list = native.resolveImports(filePath, code, flat(remappings), libs ?? [])
	const out = []
	for (let i = 0; i < list.length; i += 2) {
		out.push({ original: list[i], absolute: list[i + 1], updated: list[i + 1] })
	}
	return out
}

const moduleFactory = (filePath, code, remappings, libs) => {
	const list = native.moduleFactory(filePath, code, flat(remappings), libs ?? [])
	const out = {}
	for (let i = 0; i < list.length; i += 4) {
		out[list[i]] = { id: list[i], code: list[i + 1], rawCode: list[i + 2], importedIds: list[i + 3] }
	}
	return out
}

const graph = (roots, { changed = [], remappings, libs = [] } = {}) => {
	const [files, imports, entries, affected, faults] = native.graph(roots, changed, flat(remappings), libs)
	const errors = []
	for (let i = 0; i < faults.length; i += 3) {
		errors.push({ file: files[faults[i]], code: faults[i + 1], message: faults[i + 2] })
	}
	const names = (ids) => ids.map((id) => files[id])
	return { files, imports, entries: names(entries), affected: names(affected), errors }
}

module.exports = {
	resolveImports,
	moduleFactory,
	graph,
	// The two functions of @tevm/resolutions-rs, with the same arguments and results.
	resolveImportsJs: async (...args) => resolveImports(...args),
	moduleFactoryJs: async (...args) => moduleFactory(...args),
}
