import { createHash } from 'node:crypto'
import { access, readFile, stat } from 'node:fs/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { load } from './deps.mjs'
import { toLocation } from './diagnostics.mjs'

/**
 * @typedef {{ text: string, id: string, location: object | null }} Diagnostic
 * @typedef {{ code?: string, files: [string, string][], reads: string[], errors: Diagnostic[], warnings: Diagnostic[] }} EntryResult
 */

const { cwd } = workerData
const { runPromise } = load('effect/Effect')
const { moduleFactory } = load('@tevm/resolutions')
const { generateRuntime } = load('@tevm/runtime')
const { loadConfig, defaultConfig } = load('@tevm/config')
const solc = load('solc')

const sha256 = (/** @type {string} */ value) => createHash('sha256').update(value).digest('hex')

const needsBytecode = (/** @type {string} */ id) => id.endsWith('.s.sol')

let configKey
let config

const getConfig = async (/** @type {string} */ key) => {
	// `forge config` depends on more than files this plugin can hash, so it is never memoized.
	if (config && configKey === key && !config.foundryProject) return config
	config = await runPromise(loadConfig(cwd)).catch((error) => {
		const missing = [error?._tag, error?.name, String(error)].some((x) => String(x).includes('FailedToReadConfigError'))
		if (missing) return defaultConfig
		throw error
	})
	configKey = key
	return config
}

/** Reads every file at most once per request, so one build always sees one version of a file. */
const createFao = () => {
	const contents = new Map()
	return {
		contents,
		fao: {
			readFile: (/** @type {string} */ path) => {
				if (!contents.has(path)) contents.set(path, readFile(path, 'utf8'))
				return contents.get(path)
			},
			exists: (/** @type {string} */ path) =>
				access(path).then(
					() => true,
					() => false,
				),
			stat,
		},
	}
}

const parseGraph = async (/** @type {string} */ path, /** @type {string} */ code, settings, fao) =>
	runPromise(moduleFactory(path, code, settings.remappings, settings.libs, fao, false))

const closure = (/** @type {string} */ id, graph) => {
	const seen = new Set()
	const stack = [id]
	while (stack.length) {
		const next = stack.pop()
		if (seen.has(next)) continue
		seen.add(next)
		stack.push(...graph.get(next).importedIds)
	}
	return seen
}

const compile = (/** @type {string[]} */ entries, graph) => {
	const files = new Set(entries.flatMap((id) => [...closure(id, graph)]))
	return JSON.parse(
		solc.compile(
			JSON.stringify({
				language: 'Solidity',
				sources: Object.fromEntries([...files].map((id) => [id, { content: graph.get(id).code }])),
				settings: {
					// Only imported files need output. solc still analyzes every dependency.
					outputSelection: Object.fromEntries(
						entries.map((id) => [
							id,
							{
								'*': [
									'abi',
									'userdoc',
									...(needsBytecode(id) ? ['evm.bytecode.object', 'evm.deployedBytecode.object'] : []),
								],
							},
						]),
					),
				},
			}),
		),
	)
}

const toDiagnostic = (item, graph) => {
	const file = item.sourceLocation?.file
	const module = graph.get(file)
	return {
		file,
		id: `${item.errorCode}:${file}:${item.sourceLocation?.start}:${item.message}`,
		text: `${item.type}: ${item.message}`,
		location: module
			? toLocation(file, module.rawCode, module.code, item.sourceLocation.start, item.sourceLocation.end)
			: null,
	}
}

const compileGraph = async (/** @type {string[]} */ entries, graph, contractPackage, results) => {
	const output = compile(entries, graph)
	const diagnostics = (output.errors ?? []).map((item) => ({
		severity: item.severity,
		...toDiagnostic(item, graph),
	}))
	const errors = diagnostics.filter(({ severity }) => severity === 'error')
	const failed = []
	for (const id of entries) {
		const files = closure(id, graph)
		const visible = (list) => list.filter(({ file }) => !file || files.has(file))
		const entryErrors = visible(errors)
		if (errors.length) {
			if (entryErrors.length) failed.push(id)
			results[id] = { errors: entryErrors, warnings: [] }
			continue
		}
		const artifacts = output.contracts?.[id]
		if (!artifacts) {
			const text = 'This file declares no contract, interface or library, so there is nothing to import'
			results[id] = { errors: [{ id: `empty:${id}`, text, location: { file: id } }], warnings: [] }
			continue
		}
		results[id] = {
			errors: [],
			warnings: visible(diagnostics.filter(({ severity }) => severity !== 'error')),
			code: await runPromise(
				generateRuntime(
					Object.fromEntries(
						Object.entries(artifacts).map(([contractName, { abi, userdoc, evm }]) => [
							contractName,
							{ contractName, abi, userdoc, evm },
						]),
					),
					'mjs',
					needsBytecode(id),
					contractPackage,
				),
			),
		}
	}
	if (!errors.length) return
	// solc emits nothing for a program with an error. Files that cannot see it still deserve a result.
	const healthy = entries.filter((id) => !failed.includes(id))
	if (errors.some(({ file }) => !file) && entries.length > 1) {
		for (const id of entries) await compileGraph([id], graph, contractPackage, results)
	} else if (healthy.length) {
		await compileGraph(healthy, graph, contractPackage, results)
	}
}

const rootId = `${cwd}/__tevm_program__.sol`

/** @returns {Promise<Record<string, EntryResult>>} */
const run = async ({ entries, key, contractPackage }) => {
	const settings = await getConfig(key)
	const { fao } = createFao()
	const results = {}

	const finish = async (/** @type {string[]} */ ids, graph) => {
		await compileGraph(ids, graph, contractPackage, results)
		for (const id of ids) {
			const files = [...closure(id, graph)]
			results[id].files = files.map((file) => [file, sha256(graph.get(file).rawCode)])
			results[id].reads = files
		}
	}

	const single = async (/** @type {string} */ id) => {
		const own = createFao()
		try {
			await finish([id], await parseGraph(id, await own.fao.readFile(id), settings, own.fao))
		} catch (error) {
			const text = error instanceof Error ? error.message : String(error)
			// Watch everything that was read, so fixing any of these files triggers a rebuild.
			results[id] = {
				errors: [{ id: `graph:${text}`, text, location: { file: id } }],
				warnings: [],
				files: [],
				reads: [...new Set([id, ...own.contents.keys()])],
			}
		}
	}

	const joinable = entries.every((/** @type {string} */ id) => /^[ !#-&(-[\]-~]+$/.test(id))
	if (joinable && entries.length > 1) {
		try {
			const imports = entries.map((/** @type {string} */ id) => `import "${id}";`).join('\n')
			const graph = await parseGraph(rootId, `pragma solidity ^0.8.0;\n${imports}\n`, settings, fao)
			if (entries.every((/** @type {string} */ id) => graph.has(id))) {
				await finish(entries, graph)
				return results
			}
		} catch {
			// One unresolvable import must not hide the others: fall through to separate graphs.
		}
	}
	for (const id of entries) await single(id)
	return results
}

parentPort?.on('message', async (message) => {
	try {
		const results = await run(message)
		const cacheable = !config.foundryProject
		parentPort?.postMessage({ results, cacheable })
	} catch (error) {
		parentPort?.postMessage({ failure: error instanceof Error ? error.message : String(error) })
	}
})
