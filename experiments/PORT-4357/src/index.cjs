'use strict'

const { ImportGraph, ImportGraphError } = require('./graph.cjs')

/**
 * Same call and result as the native `moduleFactoryJs`.
 * @param {string} filePath
 * @param {string} code
 * @param {Array<[string, string]> | null} [remappings]
 * @param {string[] | null} [libs]
 * @returns {Promise<Record<string, import('./graph.cjs').Module>>}
 */
async function moduleFactoryJs(filePath, code, remappings, libs) {
	const graph = new ImportGraph({ remappings: remappings ?? [], libs: libs ?? [] })
	graph.build(filePath, code)
	return Object.fromEntries(graph.modules)
}

/**
 * Same call and result as the native `resolveImportsJs`.
 * @param {string} filePath
 * @param {string} code
 * @param {Array<[string, string]> | null} [remappings]
 * @param {string[] | null} [libs]
 */
async function resolveImportsJs(filePath, code, remappings, libs) {
	return ImportGraph.imports(filePath, code, { remappings: remappings ?? [], libs: libs ?? [] })
}

module.exports = { moduleFactoryJs, resolveImportsJs, ImportGraph, ImportGraphError }
