/**
 * Side-by-side bundlers for one entry set. Each returns the generated ESM module per entry.
 *  - today:  the workspace's own `@tevm/base-bundler` with its disk cache
 *  - better: the native Rust resolver, a comment-insensitive hash of each closure, one solc run per batch
 *  - impact: the declaration-level graph in engine.mjs, one solc run per batch
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { analyze, createImpactGraph } from './engine.mjs'

const workspace = process.env.TEVM_WORKSPACE ?? path.resolve(import.meta.dirname, '../..')
const requireFrom = (/** @type {string} */ name) => createRequire(path.join(workspace, `packages/${name}/package.json`))
const load = async (/** @type {string} */ from, /** @type {string} */ id) =>
	import(pathToFileURL(requireFrom(from).resolve(id)).href)

export const solc = requireFrom('base-bundler')('solc')
const { bundler } = await import(pathToFileURL(path.join(workspace, 'packages/base-bundler/dist/index.js')).href)
const { createCache } = await load('base-bundler', '@tevm/bundler-cache')
const { generateRuntime } = await load('base-bundler', '@tevm/runtime')
const { runPromise, runSync } = await load('base-bundler', 'effect/Effect')
const { moduleFactory } = await load('compiler', '@tevm/resolutions')

const contractPackage = '@tevm/contract'
export const counters = { solcRuns: 0, solcMs: 0 }
/** Counts every solc run, whichever bundler starts it. */
const countingSolc = new Proxy(solc, {
	get(target, key) {
		if (key !== 'compile') return target[key]
		return (/** @type {unknown[]} */ ...args) => {
			const start = performance.now()
			counters.solcRuns++
			try {
				return target.compile(...args)
			} finally {
				counters.solcMs += performance.now() - start
			}
		}
	},
})

export const nodeFiles = {
	/** @param {string} file */
	read(file) {
		try {
			return fs.readFileSync(file, 'utf8')
		} catch (error) {
			if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? ''))
				return undefined
			throw error
		}
	},
}

/**
 * Compiles many entries in one solc run. The ABI and userdoc of a file do not depend on which other files are in the run.
 * @param {Record<string, { content: string }>} sources @param {readonly string[]} entries
 * @returns {Map<string, string>} generated module per entry
 */
export const compileBatch = (sources, entries) => {
	const selection = Object.fromEntries(entries.map((entry) => [entry, { '*': ['abi', 'userdoc'] }]))
	const input = { language: 'Solidity', sources, settings: { outputSelection: selection } }
	const output = JSON.parse(countingSolc.compile(JSON.stringify(input)))
	const errors = (output.errors ?? []).filter((/** @type {{ severity: string }} */ e) => e.severity === 'error')
	if (errors.length) {
		throw new Error(
			`Compilation failed\n${errors.map((/** @type {{ formattedMessage: string }} */ e) => e.formattedMessage).join('\n')}`,
		)
	}
	return new Map(
		entries.map((entry) => {
			// Same shape as `resolveArtifacts` in @tevm/compiler.
			const artifacts = Object.fromEntries(
				Object.entries(output.contracts[entry]).map(([contractName, artifact]) => [
					contractName,
					{ contractName, ...artifact },
				]),
			)
			return [entry, runSync(generateRuntime(artifacts, 'mjs', false, contractPackage))]
		}),
	)
}

/** @typedef {{ cwd: string, entries: string[], remappings: Record<string, string>, libs: string[] }} Project */

/** @param {Project} project @param {string} cacheDir */
export const createToday = (project, cacheDir) => {
	const fao = {
		readFile: fs.promises.readFile,
		readFileSync: fs.readFileSync,
		writeFile: fs.promises.writeFile,
		writeFileSync: fs.writeFileSync,
		exists: async (/** @type {string} */ file) => fs.existsSync(file),
		existsSync: fs.existsSync,
		stat: fs.promises.stat,
		statSync: fs.statSync,
		mkdir: fs.promises.mkdir,
		mkdirSync: fs.mkdirSync,
	}
	const quiet = { log() {}, info() {}, warn() {}, error() {} }
	const config = {
		remappings: project.remappings,
		libs: project.libs,
		cacheDir,
		jsonAsConst: [],
		foundryProject: false,
	}
	const cache = createCache(cacheDir, fao, project.cwd)
	const today = bundler(config, quiet, fao, countingSolc, cache, contractPackage)
	return async () => {
		const modules = new Map()
		// The unplugin adapter asks for one module at a time. The sync variant also waits for its cache writes.
		for (const entry of project.entries)
			modules.set(entry, today.resolveEsmModuleSync(entry, project.cwd, false, false).code)
		return modules
	}
}

/** Comment-insensitive, documentation-sensitive hash. @param {string} code */
const tokenHash = (code) => {
	const { digest, broken } = analyze(code)
	return createHash('sha256')
		.update(broken ? code : digest)
		.digest('hex')
}

/** @param {Project} project @param {{ moduleFactoryJs: Function }} native */
export const createBetter = (project, native) => {
	/** @type {Map<string, { key: string, code: string }>} */
	const built = new Map()
	return async () => {
		const sources = /** @type {Record<string, { content: string }>} */ ({})
		const hashes = new Map()
		const stale = []
		for (const entry of project.entries) {
			const code = fs.readFileSync(entry, 'utf8')
			const graph = await native.moduleFactoryJs(entry, code, Object.entries(project.remappings), project.libs)
			const parts = Object.keys(graph)
				.sort()
				.map((id) => {
					if (!hashes.has(id)) hashes.set(id, tokenHash(graph[id].rawCode))
					return `${id} ${hashes.get(id)}`
				})
			const key = parts.join('\n')
			if (built.get(entry)?.key === key) continue
			stale.push({ entry, key })
			for (const id of Object.keys(graph)) sources[id] = { content: graph[id].code }
		}
		if (stale.length) {
			const modules = compileBatch(
				sources,
				stale.map(({ entry }) => entry),
			)
			for (const { entry, key } of stale) built.set(entry, { key, code: /** @type {string} */ (modules.get(entry)) })
		}
		return new Map(project.entries.map((entry) => [entry, /** @type {{ code: string }} */ (built.get(entry)).code]))
	}
}

/**
 * @param {Project} project
 * @param {string} [store] File that keeps fingerprints and modules between processes
 */
export const createImpact = (project, store) => {
	const graph = createImpactGraph({ files: nodeFiles, remappings: project.remappings, libs: project.libs })
	/** @type {Map<string, string>} */
	const modules = new Map()
	const hash = (/** @type {string} */ entry) => {
		const { pieces, problems } = /** @type {import('./engine.mjs').Fingerprint} */ (graph.fingerprint(entry))
		if (problems.length || !pieces) return undefined
		const h = createHash('sha256').update(JSON.stringify(['v1', solc.version(), contractPackage]))
		for (const key of [...pieces.keys()].sort())
			h.update(JSON.stringify([path.relative(project.cwd, key), pieces.get(key)?.replaceAll(project.cwd, '.')]))
		return h.digest('hex')
	}
	const sourcesOf = (/** @type {readonly string[]} */ entries) => {
		const paths = new Set(entries.flatMap((entry) => graph.closure(entry).files))
		return Object.fromEntries([...paths].map((file) => [file, { content: graph.linked(file) }]))
	}
	const build = (/** @type {string[]} */ stale) => {
		if (stale.length === 0) return
		const problems = stale.flatMap((entry) => graph.closure(entry).problems)
		if (problems.length) throw new Error([...new Set(problems)].join('\n'))
		for (const [entry, code] of compileBatch(sourcesOf(stale), stale)) modules.set(entry, code)
		pending = pending.filter((entry) => !stale.includes(entry))
		if (!store) return
		const saved = Object.fromEntries(
			project.entries.map((entry) => [
				path.relative(project.cwd, entry),
				{ hash: hash(entry), code: modules.get(entry) },
			]),
		)
		fs.writeFileSync(store, JSON.stringify(saved))
	}
	/** Entries whose module is out of date because an earlier build failed. @type {string[]} */
	let pending = []
	/** Entries whose import closure the last edit reached. @type {string[]} */
	let touched = []
	let started = false
	return {
		graph,
		/** @param {string[] | undefined} changed Edited files as reported by the bundler's watcher */
		async run(changed) {
			if (!started) {
				started = true
				touched = [...project.entries]
				const saved = store && fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, 'utf8')) : {}
				for (const entry of project.entries) {
					graph.track(entry)
					const previous = saved[path.relative(project.cwd, entry)]
					if (previous && previous.hash !== undefined && previous.hash === hash(entry))
						modules.set(entry, previous.code)
					else pending.push(entry)
				}
			} else {
				const verdicts = graph.update(changed ?? [])
				touched = [...verdicts.keys()]
				for (const [entry, { verdict }] of verdicts) {
					if (verdict !== 'same' && !pending.includes(entry)) pending.push(entry)
				}
			}
			build([...pending])
			return new Map(project.entries.map((entry) => [entry, /** @type {string} */ (modules.get(entry))]))
		},
		/**
		 * `same` assumes the project compiles. This type-checks the entries the last edit reached, in one solc run,
		 * so reused modules can be shown at once and compiler errors follow. Returns formatted errors.
		 */
		check() {
			if (touched.length === 0) return []
			const input = { language: 'Solidity', sources: sourcesOf(touched), settings: { outputSelection: {} } }
			const output = JSON.parse(countingSolc.compile(JSON.stringify(input)))
			return (output.errors ?? [])
				.filter((/** @type {{ severity: string }} */ e) => e.severity === 'error')
				.map((/** @type {{ formattedMessage: string }} */ e) => e.formattedMessage)
		},
	}
}

/** Time to resolve every entry's import graph, without compiling. @param {Project} project @param {{ moduleFactoryJs: Function } | undefined} native */
export const timeResolvers = async (project, native) => {
	const files = {
		readFile: fs.promises.readFile,
		readFileSync: fs.readFileSync,
		existsSync: fs.existsSync,
		exists: async (/** @type {string} */ f) => fs.existsSync(f),
	}
	/** @type {Record<string, () => Promise<unknown>>} */
	const lanes = {
		'JavaScript package': async () => {
			for (const entry of project.entries)
				await runPromise(
					moduleFactory(entry, fs.readFileSync(entry, 'utf8'), project.remappings, project.libs, files, false),
				)
		},
		...(native && {
			'Rust package': async () => {
				for (const entry of project.entries)
					await native.moduleFactoryJs(
						entry,
						fs.readFileSync(entry, 'utf8'),
						Object.entries(project.remappings),
						project.libs,
					)
			},
		}),
		'impact graph, from nothing': async () => {
			const graph = createImpactGraph({ files: nodeFiles, remappings: project.remappings, libs: project.libs })
			for (const entry of project.entries) graph.track(entry)
		},
	}
	/** @type {Record<string, number[]>} */
	const times = Object.fromEntries(Object.keys(lanes).map((name) => [name, []]))
	for (let round = 0; round < 7; round++) {
		for (const [name, run] of Object.entries(lanes)) {
			const start = performance.now()
			await run()
			if (round > 1) times[name].push(performance.now() - start)
		}
	}
	return times
}
