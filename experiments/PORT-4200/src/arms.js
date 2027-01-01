/** The three designs under comparison. Each takes the same project and returns the same shape. */
import './hooks.js'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { Effect } from 'effect'
import { inputDigest, sealGraph } from './sealGraph.js'

const { compileContractSync } = await import('../../../packages/compiler/src/compiler/compileContractsSync.js')
const { moduleFactory } = await import('../../../packages/resolutions/src/index.js')
const { updateImportPaths } = await import('../../../packages/resolutions/src/utils/updateImportPath.js')
const { scanSolidityImports } = await import('../../../packages/resolutions/src/utils/scanSolidityImports.js')

const require = createRequire(import.meta.url)
export const solc = require('solc')
const quiet = { error() {}, warn() {}, info() {}, log() {} }

/** @typedef {{ entry: string, root: string, remappings: Record<string, string>, libs: string[] }} Project */

/** The output selection `compileContractSync` uses for `includeAst` and `includeBytecode`. */
const outputSelection = {
	'*': {
		'*': [
			'abi',
			'userdoc',
			'evm.bytecode.object',
			'evm.deployedBytecode.object',
			'evm.deployedBytecode.sourceMap',
			'evm.bytecode.sourceMap',
			'metadata',
		],
		'': ['ast'],
	},
}

/** @param {any} input */
export const compile = (input) => {
	const output = JSON.parse(solc.compile(JSON.stringify(input)))
	const errors = (output.errors ?? []).filter((/** @type {any} */ e) => e.severity === 'error')
	if (errors.length > 0) throw new Error(errors.map((/** @type {any} */ e) => e.formattedMessage).join('\n'))
	return output
}

/** solc `src` offsets count UTF-8 bytes. JavaScript strings and editors count UTF-16 units. */
const byteToIndex = (/** @type {string} */ code, /** @type {number} */ offset) =>
	Buffer.from(code, 'utf8').subarray(0, offset).toString('utf8').length

/** Today: the repository's production pipeline, called as is. */
export const today = {
	name: 'today',
	resolve: (/** @type {Project} */ p) =>
		Effect.runSync(
			moduleFactory(p.entry, fs.readFileSync(p.entry, 'utf8'), p.remappings, p.libs, /** @type {any} */ (fs), true),
		),
	build(/** @type {Project} */ p) {
		const log = console.log
		console.log = () => {} // compileContractSync prints the whole error list on failure
		try {
			const { solcInput: input, solcOutput: output } = compileContractSync(
				p.entry,
				p.root,
				/** @type {any} */ (p),
				true,
				true,
				/** @type {any} */ (fs),
				quiet,
				solc,
			)
			const files = Object.fromEntries(Object.keys(input.sources).map((name) => [name, name]))
			return { input, output, entry: p.entry, files }
		} finally {
			console.log = log
		}
	},
	/** The correction `convertSolcAstToTsDefinitionInfo` applies: shift by the total change in length. */
	locate(/** @type {any} */ built, /** @type {string} */ name, /** @type {number} */ offset) {
		const raw = fs.readFileSync(built.files[name], 'utf8')
		return offset - (built.input.sources[name].content.length - raw.length)
	},
}

/** Best improvement on the current stack: still rewrites, but to portable names, and keeps an edit map. */
export const improved = {
	name: 'improved',
	resolve(/** @type {Project} */ p) {
		const modules = today.resolve(p)
		const portable = (/** @type {string} */ id) => (id.startsWith(`${p.root}/`) ? id.slice(p.root.length + 1) : id)
		const sources = [...modules.values()].map((module) => {
			const raw = /** @type {string} */ (module.rawCode)
			const imports = scanSolidityImports(raw)
			const content = Effect.runSync(
				updateImportPaths(
					raw,
					imports.map(({ path }, i) => ({
						original: path,
						absolute: /** @type {string} */ (module.importedIds[i]),
						updated: portable(/** @type {string} */ (module.importedIds[i])),
					})),
				),
			)
			return /** @type {const} */ ([portable(module.id), { content }])
		})
		sources.sort(([a], [b]) => (a < b ? -1 : 1))
		return {
			entry: portable(p.entry),
			sources: Object.fromEntries(sources),
			files: Object.fromEntries([...modules.keys()].map((id) => [portable(id), id])),
		}
	},
	build(/** @type {Project} */ p) {
		const { entry, sources, files } = improved.resolve(p)
		const input = { language: 'Solidity', sources, settings: { outputSelection } }
		return { input, output: compile(input), entry, files }
	},
	locate(/** @type {any} */ built, /** @type {string} */ name, /** @type {number} */ offset) {
		const raw = fs.readFileSync(built.files[name], 'utf8')
		const code = built.input.sources[name].content
		const index = byteToIndex(code, offset)
		const before = scanSolidityImports(raw)
		let shift = 0
		scanSolidityImports(code).forEach((edit, i) => {
			const original = /** @type {{ start: number, end: number }} */ (before[i])
			if (edit.end <= index) shift = edit.end - original.end
		})
		return index - shift
	},
}

/** Fundamentally different: sources are never edited, and solc receives the resolution as data. */
export const sealed = {
	name: 'sealed',
	resolve: (/** @type {Project} */ p) => sealGraph(p),
	input(/** @type {ReturnType<typeof sealGraph>} */ graph) {
		return {
			language: 'Solidity',
			sources: graph.sources,
			settings: { remappings: graph.remappings, outputSelection },
		}
	},
	build(/** @type {Project} */ p) {
		const graph = sealGraph(p)
		const input = sealed.input(graph)
		return { input, output: compile(input), entry: graph.entry, files: graph.files, graph }
	},
	locate(/** @type {any} */ built, /** @type {string} */ name, /** @type {number} */ offset) {
		return byteToIndex(built.input.sources[name].content, offset)
	},
}

export const arms = [today, improved, sealed]

/** Compiles through a content-addressed cache that any machine may share. */
export const buildCached = (/** @type {any} */ input, /** @type {Map<string, string>} */ cache) => {
	const key = inputDigest(input, solc.version())
	const hit = cache.get(key)
	if (hit !== undefined) return { hit: true, output: JSON.parse(hit) }
	const output = compile(input)
	cache.set(key, JSON.stringify(output))
	return { hit: false, output }
}
