import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { solcPath, workspace } from './deps.js'
import { collectDeclarations, createHotArtifact, needsAst } from './hotArtifact.js'
import { createSolcHost } from './solcHost.js'

const { moduleFactory } = await workspace('resolutions')
const { generateRuntime } = await workspace('runtime')
const { runPromise } = await import(
	new URL('../../../packages/base-bundler/node_modules/effect/dist/esm/Effect.js', import.meta.url).href
)

/**
 * @typedef {object} Failure
 * @property {string} message
 * @property {string} [file]
 * @property {number} [line]
 * @property {number} [column]
 *
 * @typedef {object} Result
 * @property {string[]} files every source that influenced the result, also when it failed
 * @property {string[]} missing paths whose creation could fix a failure
 * @property {string} [code]
 * @property {Record<string, ReturnType<typeof createHotArtifact>>} [hot]
 * @property {Failure[]} [failures]
 * @property {string[]} [warnings]
 *
 * @typedef {{ file: string, resolve: (result: Result) => void, reject: (error: unknown) => void }} Request
 */

/**
 * Compiles every contract the bundler asks for in one persistent session.
 *
 * Requests that arrive together share one solc run over the union of their
 * import graphs, so a library imported by forty contracts is analysed once.
 * Code is generated only for the requested files.
 *
 * @param {object} options
 * @param {any} options.config resolved @tevm/config
 * @param {string} options.cwd
 * @param {string} options.contractPackage
 * @param {boolean} options.live emit what a live swap needs
 * @param {boolean} [options.batch] share one solc run between concurrent requests
 * @param {boolean} [options.worker] keep solc off the bundler's thread
 */
export const createSession = ({ config: initialConfig, cwd, contractPackage, live, batch = true, worker = true }) => {
	let config = initialConfig
	const solc = createSolcHost({ solcPath, worker })
	const stats = { compiles: 0, requests: 0, solcMs: 0 }
	/** @type {Request[]} */
	let queue = []
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let timer
	/** @type {Promise<void>} */
	let running = Promise.resolve()

	/** Resolves an import graph with the production resolver and records what it touched. */
	const loadGraph = async (/** @type {string[]} */ entries) => {
		/** @type {Map<string, Promise<string>>} */
		const reads = new Map()
		/** @type {Set<string>} */
		const missing = new Set()
		const read = (/** @type {string} */ path) => {
			let content = reads.get(path)
			if (!content) {
				content = readFile(path, 'utf8')
				content.catch(() => missing.add(path))
				reads.set(path, content)
			}
			return content
		}
		const fao = { readFile: read }
		const root = join(cwd, '__tevm_session__.sol')
		try {
			const modules = await runPromise(
				entries.length === 1
					? moduleFactory(entries[0], await read(entries[0]), config.remappings, config.libs, fao, false)
					: moduleFactory(
							root,
							// Never compiled: it only makes the resolver walk every graph once.
							`pragma solidity ^0.8.0;\n${entries.map((entry) => `import "${entry}";`).join('\n')}`,
							config.remappings,
							config.libs,
							fao,
							false,
						),
			)
			modules.delete(root)
			return { modules, touched: [...reads.keys()], missing: [] }
		} catch (error) {
			return { error, touched: [...reads.keys()].filter((path) => !missing.has(path)), missing: [...missing] }
		}
	}

	const reach = (/** @type {Map<string, any>} */ modules, /** @type {string} */ entry) => {
		const seen = new Set([entry])
		for (const id of seen) for (const next of modules.get(id).importedIds) seen.add(next)
		return seen
	}

	const locate = (/** @type {any} */ error, /** @type {Map<string, any>} */ modules) => {
		const { file, start } = error.sourceLocation ?? {}
		const code = modules.get(file)?.code
		if (code === undefined || !(start >= 0)) return { message: error.formattedMessage ?? error.message, file }
		// solc counts UTF-8 bytes.
		const before = Buffer.from(code).subarray(0, start).toString().split('\n')
		return {
			message: `${error.type}: ${error.message}`,
			file,
			line: before.length,
			column: /** @type {string} */ (before.at(-1)).length + 1,
		}
	}

	const run = async (/** @type {string[]} */ entries) => {
		/** @type {Map<string, Result>} */
		const results = new Map()
		/** @type {Map<string, any>} */
		const modules = new Map()
		/** @type {Map<string, Set<string>>} */
		const graphs = new Map()

		const add = (/** @type {Awaited<ReturnType<typeof loadGraph>>} */ graph) => {
			for (const [id, module] of graph.modules) modules.set(id, module)
		}
		// A remapping that matches an absolute entry path would redirect the shared root's imports.
		const redirected = entries.some((entry) => Object.keys(config.remappings).some((key) => entry.startsWith(key)))
		const whole = redirected ? { error: undefined } : await loadGraph(entries)
		if (whole.modules) {
			add(whole)
			for (const entry of entries) graphs.set(entry, reach(modules, entry))
		} else {
			// One unresolvable graph must not take the others down.
			for (const entry of entries) {
				const graph = await loadGraph([entry])
				if (graph.modules) {
					add(graph)
					graphs.set(entry, reach(graph.modules, entry))
				} else {
					results.set(entry, {
						files: graph.touched,
						missing: graph.missing,
						failures: [{ message: String(graph.error?.message ?? graph.error), file: graph.touched.at(-1) ?? entry }],
					})
				}
			}
		}

		let pending = new Set(graphs.keys())
		while (pending.size > 0) {
			/** @type {Set<string>} */
			const files = new Set()
			for (const entry of pending) for (const file of /** @type {any} */ (graphs.get(entry))) files.add(file)
			/** @type {Record<string, Record<string, string[]>>} */
			const outputSelection = {}
			for (const entry of pending) {
				const wantsCode = live || entry.endsWith('.s.sol')
				outputSelection[entry] = {
					'*': [
						'abi',
						'userdoc',
						...(wantsCode ? ['evm.bytecode.object', 'evm.deployedBytecode.object'] : []),
						...(live
							? ['evm.deployedBytecode.immutableReferences', 'evm.deployedBytecode.linkReferences', 'storageLayout']
							: []),
					],
				}
				const graph = [.../** @type {Set<string>} */ (graphs.get(entry))]
				const described = live ? graph.filter((file) => needsAst(modules.get(file).rawCode)) : []
				for (const file of described.length > 0 ? [entry, ...described] : []) {
					outputSelection[file] = { ...outputSelection[file], '': ['ast'] }
				}
			}
			const startedAt = performance.now()
			const output = await solc.compile({
				language: 'Solidity',
				sources: Object.fromEntries([...files].map((id) => [id, { content: modules.get(id).code }])),
				settings: { outputSelection },
			})
			stats.compiles++
			stats.solcMs += performance.now() - startedAt

			const errors = (output.errors ?? []).filter((/** @type {any} */ { severity }) => severity === 'error')
			const warnings = (output.errors ?? []).filter((/** @type {any} */ { severity }) => severity !== 'error')
			const blamed = new Set(errors.map((/** @type {any} */ error) => error.sourceLocation?.file))
			const failed = [...pending].filter((entry) =>
				[...blamed].some((file) => file && /** @type {Set<string>} */ (graphs.get(entry)).has(file)),
			)
			if (errors.length > 0) {
				// Fail only the contracts that can see the broken file and compile the rest again.
				for (const entry of failed.length > 0 ? failed : [...pending]) {
					const graph = /** @type {Set<string>} */ (graphs.get(entry))
					results.set(entry, {
						files: [...graph],
						missing: [],
						failures: errors
							.filter((/** @type {any} */ e) => failed.length === 0 || graph.has(e.sourceLocation?.file))
							.map((/** @type {any} */ e) => locate(e, modules)),
					})
				}
				pending = failed.length > 0 ? new Set([...pending].filter((entry) => !failed.includes(entry))) : new Set()
				continue
			}

			const declarations = collectDeclarations(output.sources ?? {})
			for (const entry of pending) {
				const graph = /** @type {Set<string>} */ (graphs.get(entry))
				const contracts = output.contracts?.[entry] ?? {}
				const includeBytecode = entry.endsWith('.s.sol')
				const artifacts = Object.fromEntries(
					Object.entries(contracts).map(([contractName, contract]) => [
						contractName,
						{
							contractName,
							abi: contract.abi,
							userdoc: contract.userdoc,
							// The module must stay byte-identical to the one the current plugin emits.
							evm: includeBytecode
								? {
										bytecode: { object: contract.evm.bytecode.object },
										deployedBytecode: { object: contract.evm.deployedBytecode.object },
									}
								: undefined,
						},
					]),
				)
				const hasArtifacts = Object.keys(artifacts).length > 0
				results.set(entry, {
					files: [...graph],
					missing: [],
					code: hasArtifacts
						? await runPromise(generateRuntime(artifacts, 'mjs', includeBytecode, contractPackage))
						: `// there were no artifacts for ${entry}. This is likely a bug in tevm`,
					hot: live
						? Object.fromEntries(
								Object.entries(contracts).map(([name, contract]) => [
									name,
									createHotArtifact(name, entry, contract, output.sources ?? {}, declarations),
								]),
							)
						: undefined,
					warnings: warnings
						.filter((/** @type {any} */ w) => graph.has(w.sourceLocation?.file))
						.map((/** @type {any} */ w) => w.formattedMessage),
				})
			}
			pending = new Set()
		}
		return results
	}

	const flush = () => {
		timer = undefined
		const requests = queue
		queue = []
		running = running.then(async () => {
			try {
				const results = await run([...new Set(requests.map(({ file }) => file))])
				for (const { file, resolve } of requests) resolve(/** @type {Result} */ (results.get(file)))
			} catch (error) {
				for (const { reject } of requests) reject(error)
			}
		})
	}

	return {
		stats,
		/** @param {any} next resolved @tevm/config for the following requests */
		configure: (next) => {
			config = next
		},
		/**
		 * @param {string} file absolute path
		 * @returns {Promise<Result>}
		 */
		request: (file) => {
			stats.requests++
			return new Promise((resolve, reject) => {
				queue.push({ file, resolve, reject })
				if (!batch) {
					flush()
					return
				}
				// webpack hands over modules in bursts; a short quiet period collects the burst.
				clearTimeout(timer)
				timer = setTimeout(flush, 4)
			})
		},
		close: () => solc.close(),
	}
}
