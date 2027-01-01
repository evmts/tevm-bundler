/**
 * Side-by-side candidate for `@tevm/base-bundler` + `@tevm/bundler-cache`: the same Solidity gives
 * the same bytecode in every checkout, and is compiled once for all of them.
 */
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { generateRuntime } from '@tevm/runtime'
import { runPromise } from 'effect/Effect'
import { actionKey, createNamer, createSolcInput, resolveCanonicalGraph, sha256 } from './canonicalGraph.mjs'

const requireSolc = createRequire(new URL('../../packages/base-bundler/package.json', import.meta.url))

/** Identified by the compiler's bytes, and loaded only when something has to be compiled. */
export const createLazySolc = (onCompile = () => {}) => {
	let id
	return {
		id: () => {
			id ??= readFile(requireSolc.resolve('solc/soljson.js')).then(sha256)
			return id
		},
		compile: (input) => {
			onCompile()
			return JSON.parse(requireSolc('solc').compile(JSON.stringify(input)))
		},
	}
}

/** `absolutePath` is a source unit name on source units and import directives. */
const restoreAstPaths = (node, idByName) => {
	if (Array.isArray(node)) return node.map((item) => restoreAstPaths(item, idByName))
	if (!node || typeof node !== 'object') return node
	return Object.fromEntries(
		Object.entries(node).map(([key, value]) => {
			const isPath = key === 'absolutePath' || (key === 'file' && node.nodeType === 'ImportDirective')
			return [key, isPath ? (idByName.get(value) ?? value) : restoreAstPaths(value, idByName)]
		}),
	)
}

/**
 * @param {object} options
 * @param {string} options.root - Project directory; files below it get portable names
 * @param {Record<string, string>} [options.extraRoots]
 * @param {{ remappings: Record<string, string>, libs: string[] }} options.config
 * @param {ReturnType<typeof import('./store.mjs').createStore>} options.store
 * @param {ReturnType<typeof createLazySolc>} options.compiler
 * @param {boolean} [options.audit] - Recompile every hit and reject a store whose record disagrees
 */
export const createPortableBundler = ({
	root,
	extraRoots,
	config,
	store,
	compiler,
	contractPackage = '@tevm/contract',
	logger = console,
	audit = false,
}) => {
	const nameOf = createNamer(root, extraRoots)
	const inFlight = new Map()

	const compile = (entry, input) => {
		const output = compiler.compile(input)
		const errors = output.errors?.filter(({ type }) => type !== 'Warning') ?? []
		if (errors.length > 0) {
			logger.error('Compilation errors:', errors)
			throw new Error('Compilation failed')
		}
		const contracts = output.contracts?.[entry]
		if (!contracts || Object.keys(contracts).length === 0) throw new Error(`No contracts in ${entry}`)
		return { contracts: JSON.stringify(contracts), output: JSON.stringify(output) }
	}

	const compileAndStore = async (key, entry, input) => {
		const built = compile(entry, input)
		try {
			const [contracts, output] = await Promise.all([store.putBlob(built.contracts), store.putBlob(built.output)])
			await store.putAction(key, { contracts, output })
		} catch (error) {
			logger.warn(`could not write the compile store: ${error}`)
		}
		return built
	}

	/** `needsOutput` is false for bundling, which reads only the entry's ABI and bytecode. */
	const load = async (key, entry, input, needsOutput) => {
		const record = await store.getAction(key)
		if (record) {
			const [contracts, output] = await Promise.all([
				store.getBlob(record.contracts),
				needsOutput ? store.getBlob(record.output) : undefined,
			])
			if (contracts !== undefined && (!needsOutput || output !== undefined)) {
				if (audit) {
					const built = compile(entry, input)
					if (sha256(built.contracts) !== record.contracts.hash || sha256(built.output) !== record.output.hash) {
						throw new Error(`Compile store disagrees with solc for ${entry} (action ${key})`)
					}
				}
				return { contracts, output }
			}
		}
		return compileAndStore(key, entry, input)
	}

	return {
		async resolveModule(modulePath, moduleType, includeAst = false, includeBytecode = false) {
			const graph = await resolveCanonicalGraph(path.resolve(root, modulePath), config, nameOf)
			const solcInput = createSolcInput(graph, includeAst, includeBytecode)
			const key = actionKey(await compiler.id(), graph.entry, solcInput)
			const flight = `${key}:${includeAst}`
			if (!inFlight.has(flight)) {
				inFlight.set(
					flight,
					load(key, graph.entry, solcInput, includeAst).finally(() => inFlight.delete(flight)),
				)
			}
			const loaded = await inFlight.get(flight)
			const artifacts = Object.fromEntries(
				Object.entries(JSON.parse(loaded.contracts)).map(([contractName, { abi, userdoc, evm }]) => [
					contractName,
					{ contractName, abi, userdoc, evm },
				]),
			)
			const code = await runPromise(generateRuntime(artifacts, moduleType, includeBytecode, contractPackage))
			let asts
			if (includeAst) {
				const idByName = new Map(Object.values(graph.modules).map(({ id, name }) => [name, id]))
				asts = Object.fromEntries(
					Object.entries(JSON.parse(loaded.output).sources).map(([name, { ast }]) => [
						idByName.get(name),
						restoreAstPaths(ast, idByName),
					]),
				)
			}
			return { code, artifacts, modules: graph.modules, asts, solcInput, key, portable: graph.portable }
		},
	}
}
