/**
 * Resolves an entry's import graph with the production resolver, then names every module by its
 * location inside a declared root instead of by its absolute path.
 *
 * solc hashes source unit names into the metadata it appends to bytecode, so these names decide
 * both whether a compile result can be reused elsewhere and whether two machines produce the
 * same bytecode.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runPromise } from 'effect/Effect'
import { resolveImports } from '../../packages/resolutions/src/resolveImports.js'
import { updateImportPaths } from '../../packages/resolutions/src/utils/updateImportPath.js'
import { updatePragma } from '../../packages/resolutions/src/utils/updatePragma.js'

export const sha256 = (value) => createHash('sha256').update(value).digest('hex')

const relativeInside = (root, file) => {
	const relative = path.relative(root, file)
	const outside =
		relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
	return outside ? undefined : relative.split(path.sep).join('/')
}

/**
 * The project root maps to bare relative names (`contracts/Token.sol`). Every other root is
 * prefixed. A file outside all roots keeps its absolute path: still correct, but not shareable.
 * @param {string} projectRoot
 * @param {Record<string, string>} [extraRoots] - Stable name to directory, e.g. a hoisted node_modules
 */
export const createNamer = (projectRoot, extraRoots = {}) => {
	const roots = [
		{ dir: path.resolve(projectRoot), prefix: '' },
		...Object.entries(extraRoots).map(([name, dir]) => ({ dir: path.resolve(dir), prefix: `__root__/${name}/` })),
	].sort((a, b) => b.dir.length - a.dir.length)
	return (file) => {
		for (const { dir, prefix } of roots) {
			const relative = relativeInside(dir, file)
			if (relative !== undefined) return { name: `${prefix}${relative}`, portable: true }
		}
		return { name: `__external__${file.startsWith('/') ? '' : '/'}${file}`, portable: false }
	}
}

/**
 * @returns {Promise<{ entry: string, modules: Record<string, { id: string, name: string, rawCode: string, code: string, importedIds: string[] }>, portable: boolean }>}
 */
export const resolveCanonicalGraph = async (entryFile, config, nameOf) => {
	const modules = {}
	const idByName = new Map()
	let portable = true
	const pending = [entryFile]
	while (pending.length > 0) {
		const id = pending.pop()
		if (Object.hasOwn(modules, id)) continue
		const named = nameOf(id)
		// Two files under one name would compile only one of them.
		if (idByName.has(named.name))
			throw new Error(`Source name ${named.name} is ambiguous: ${idByName.get(named.name)}, ${id}`)
		idByName.set(named.name, id)
		portable &&= named.portable
		const rawCode = await readFile(id, 'utf8')
		const imports = await runPromise(resolveImports(id, rawCode, config.remappings, config.libs, false))
		const canonicalImports = imports.map((item) => ({ ...item, updated: nameOf(item.absolute).name }))
		const code = await runPromise(updatePragma(await runPromise(updateImportPaths(rawCode, canonicalImports))))
		const importedIds = imports.map(({ absolute }) => absolute)
		modules[id] = { id, name: named.name, rawCode, code, importedIds }
		pending.push(...importedIds)
	}
	return { entry: nameOf(entryFile).name, modules, portable }
}

/** Same settings as `compileContract` in `@tevm/compiler`; only the source unit names differ. */
export const createSolcInput = (graph, includeAst, includeBytecode) => ({
	language: 'Solidity',
	sources: Object.fromEntries(
		Object.values(graph.modules)
			.sort((a, b) => (a.name < b.name ? -1 : 1))
			.map(({ name, code }) => [name, { content: code }]),
	),
	settings: {
		outputSelection: {
			'*': {
				'*': ['abi', 'userdoc', ...(includeBytecode ? ['evm.bytecode.object', 'evm.deployedBytecode.object'] : [])],
				...(includeAst ? { '': ['ast'] } : {}),
			},
		},
	},
})

/**
 * The key covers everything the output is a function of: the compiler's bytes, the settings, and
 * every canonical source. Remapping and library changes need no separate fingerprint because they
 * only matter through the sources they select.
 */
export const actionKey = (compilerId, entry, solcInput) =>
	sha256(
		JSON.stringify([
			'port-4146/1',
			compilerId,
			entry,
			solcInput.language,
			solcInput.settings,
			Object.entries(solcInput.sources).map(([name, { content }]) => [name, sha256(content)]),
		]),
	)
