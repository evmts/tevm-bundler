import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { load } from './deps.mjs'

const formatVersion = 1
const sidecars = ['.ts', '.js', '.mjs', '.cjs']
const configFiles = ['tevm.config.json', 'tevm.json', 'jsconfig.json', 'tsconfig.json', 'remappings.txt']

const sha256 = (/** @type {string} */ value) => createHash('sha256').update(value).digest('hex')

const readOptional = (/** @type {string} */ path) => {
	try {
		return readFileSync(path, 'utf8')
	} catch {
		return undefined
	}
}

const isThirdParty = (/** @type {string} */ path) => path.includes('node_modules')

const findContractPackage = (/** @type {string} */ cwd) => {
	const require = createRequire(`${cwd}/`)
	return (
		['tevm/contract', '@tevm/contract'].find((name) => {
			try {
				return require.resolve(name)
			} catch {
				return undefined
			}
		}) ?? 'tevm/contract'
	)
}

/**
 * Compiles all `.sol` imports of a build together, in as few solc programs as possible, off the
 * main thread. It never loads the compiler when nothing changed.
 *
 * @param {{ cwd?: string, cacheDir?: string | false, workers?: number, batch?: boolean, prefetch?: boolean }} [options]
 *   `workers`, `batch` and `prefetch` exist so the benchmark can measure each idea separately.
 * @returns {import('esbuild').Plugin}
 */
export const liveSolidity = (options = {}) => ({
	name: '@tevm/live-solidity',
	setup(build) {
		if ('solc' in options) throw new Error('This experiment only supports the bundled solc version')
		const poolSize = options.workers ?? 1
		if (!Number.isSafeInteger(poolSize) || poolSize < 1 || poolSize > 8) {
			throw new RangeError('workers must be an integer from 1 to 8')
		}
		const cwd = resolve(options.cwd ?? build.initialOptions.absWorkingDir ?? process.cwd())
		const cacheDir = options.cacheDir === false ? undefined : resolve(cwd, options.cacheDir ?? '.tevm/live')
		const manifestPath = cacheDir && join(cacheDir, 'manifest.json')
		const solcVersion = load('solc/package.json').version
		const contractPackage = findContractPackage(cwd)

		/** @type {Record<string, { files: [string, string][], codeHash: string, key: string, warnings: any[], code?: string }>} */
		const entries = {}
		if (manifestPath) {
			const raw = readOptional(manifestPath)
			if (raw) {
				try {
					const manifest = JSON.parse(raw)
					if (manifest?.version === formatVersion && manifest.entries && typeof manifest.entries === 'object') {
						for (const [id, entry] of Object.entries(manifest.entries)) {
							// Only use metadata. Generated code is loaded from a separate, digest-checked file.
							if (!id.endsWith('.sol') || !Array.isArray(entry?.files) || !entry.files.length) continue
							if (!Array.isArray(entry.warnings) || !entry.warnings.every((w) => typeof w?.text === 'string')) continue
							if (
								!entry.files.every(
									(pair) => Array.isArray(pair) && pair.length === 2 && pair.every((s) => typeof s === 'string'),
								)
							)
								continue
							if (!entry.files.some(([file]) => file === id)) continue
							const { files, codeHash, key, warnings } = entry
							entries[id] = { files, codeHash, key, warnings }
						}
					}
				} catch (error) {
					if (!(error instanceof SyntaxError)) throw error
				}
			}
		}

		let configKey = ''
		let manifestDirty = false
		/** @type {Map<string, string | undefined>} */
		let hashes = new Map()
		/** @type {Map<string, Promise<any>>} */
		let inFlight = new Map()
		let reported = new Set()
		let used = new Set()

		// --- compiler pool ------------------------------------------------------------------
		const batch = options.batch ?? true
		/** @typedef {{ id: string, resolve: (value: any) => void }} Task */
		/** @type {{ thread: Worker, running: Task[] }[]} */
		const pool = []
		/** @type {Task[]} */
		let queue = []
		let flushScheduled = false
		let disposed = false

		const failure = (/** @type {string} */ text) => (/** @type {string} */ id) => ({
			errors: [{ id: `worker:${text}`, text, location: null }],
			warnings: [],
			files: [],
			reads: [id],
		})
		const settle = (/** @type {(typeof pool)[number]} */ member, /** @type {(id: string) => any} */ toResult) => {
			const done = member.running
			member.running = []
			member.thread.unref()
			for (const { id, resolve } of done) resolve(toResult(id))
			schedule()
		}
		const startWorker = () => {
			const thread = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { cwd } })
			const member = { thread, running: /** @type {Task[]} */ ([]) }
			thread.on('message', (message) =>
				settle(
					member,
					message.failure
						? failure(message.failure)
						: (id) => ({ ...message.results[id], cacheable: message.cacheable }),
				),
			)
			const stopped = (/** @type {string} */ reason) => {
				const index = pool.indexOf(member)
				if (index === -1) return
				pool.splice(index, 1)
				settle(member, failure(`The Solidity compiler worker stopped: ${reason}`))
			}
			thread.on('error', (error) => stopped(error.message))
			thread.on('exit', (code) => stopped(`exit code ${code}`))
			thread.unref()
			pool.push(member)
			return member
		}

		/**
		 * Splits the queue into programs. solc generates code for every requested file as soon as one
		 * of them wants bytecode, so files that only need an ABI must never share a program with those.
		 */
		const planPrograms = () => {
			if (!batch) return queue.map((task) => [task])
			const interfaces = queue.filter(({ id }) => !id.endsWith('.s.sol'))
			const deployable = queue.filter(({ id }) => id.endsWith('.s.sol'))
			// Every program repeats the analysis of shared imports, so only split when there is enough to share.
			const shards = Math.min(poolSize, Math.ceil(deployable.length / 4))
			const programs = Array.from({ length: shards }, (_, i) => deployable.filter((_, k) => k % shards === i))
			return interfaces.length ? [interfaces, ...programs] : programs
		}
		const flush = () => {
			flushScheduled = false
			if (queue.length === 0 || disposed) return
			const programs = planPrograms()
			// Loading solc takes longer than a small program, so only a larger one starts another worker.
			const wanted = Math.min(poolSize, batch ? 1 + programs.filter((program) => program.length >= 3).length : 1)
			for (const program of programs) {
				const member =
					pool.find(({ running }) => running.length === 0) ?? (pool.length < wanted ? startWorker() : undefined)
				if (!member) return
				queue = queue.filter((task) => !program.includes(task))
				member.running = program
				member.thread.ref()
				member.thread.postMessage({ entries: program.map(({ id }) => id), key: configKey, contractPackage })
			}
		}
		const schedule = () => {
			if (flushScheduled || queue.length === 0) return
			flushScheduled = true
			// esbuild asks for sibling imports in one burst. A short wait turns the burst into few programs.
			setTimeout(flush, 3)
		}

		// --- incremental state --------------------------------------------------------------
		const hashOf = (/** @type {string} */ file) => {
			if (!hashes.has(file)) {
				const text = readOptional(file)
				hashes.set(file, text === undefined ? undefined : sha256(text))
			}
			return hashes.get(file)
		}
		const isFresh = (/** @type {string} */ id) => {
			const entry = entries[id]
			return Boolean(entry && entry.key === configKey && entry.files.every(([file, hash]) => hashOf(file) === hash))
		}
		const codePath = (/** @type {string} */ id) => join(String(cacheDir), `${sha256(id)}.mjs`)
		const readCode = (/** @type {string} */ id) => {
			const entry = entries[id]
			if (entry.code === undefined && cacheDir) {
				const code = readOptional(codePath(id))
				if (code !== undefined && sha256(code) === entry.codeHash) entry.code = code
			}
			return entry.code
		}
		const writeAtomically = (/** @type {string} */ path, /** @type {string} */ content) => {
			const temporary = `${path}.${process.pid}.tmp`
			writeFileSync(temporary, content)
			renameSync(temporary, path)
		}

		const compile = (/** @type {string} */ id) => {
			let pending = inFlight.get(id)
			if (!pending) {
				pending = new Promise((resolve) => queue.push({ id, resolve })).then((result) => {
					if (result.code !== undefined && result.cacheable) {
						const { code, files, warnings } = result
						entries[id] = { files, warnings, code, codeHash: sha256(code), key: configKey }
						if (cacheDir) {
							mkdirSync(cacheDir, { recursive: true })
							writeAtomically(codePath(id), code)
							manifestDirty = true
						}
					}
					return result
				})
				inFlight.set(id, pending)
				schedule()
			}
			return pending
		}

		// A project that was never built needs the compiler, so load it while esbuild starts.
		if (options.prefetch !== false && Object.keys(entries).length === 0) startWorker()

		build.onStart(() => {
			hashes = new Map()
			inFlight = new Map()
			reported = new Set()
			configKey = sha256(
				JSON.stringify([
					formatVersion,
					solcVersion,
					contractPackage,
					configFiles.map((file) => readOptional(join(cwd, file)) ?? null),
				]),
			)
			const previous = used.size ? used : new Set(Object.keys(entries))
			used = new Set()
			if (options.prefetch !== false) {
				for (const id of previous) if (existsSync(id) && !isFresh(id)) compile(id)
			}
		})

		build.onResolve({ filter: /^(@tevm|tevm)\/contract$/ }, (args) => {
			if (args.pluginData?.liveSolidity) return undefined
			const generated = args.importer.endsWith('.sol')
			const foreign = !args.importer.startsWith(cwd) && !isThirdParty(args.importer)
			if (!generated && !foreign) return undefined
			return build.resolve(args.path, { kind: args.kind, resolveDir: cwd, pluginData: { liveSolidity: true } })
		})

		build.onLoad({ filter: /\.sol$/, namespace: 'file' }, async ({ path }) => {
			if (sidecars.some((extension) => existsSync(`${path}${extension}`))) return undefined
			used.add(path)
			const cached = isFresh(path) ? readCode(path) : undefined
			const result =
				cached === undefined
					? await compile(path)
					: { code: cached, errors: [], warnings: entries[path].warnings, reads: entries[path].files.map(([f]) => f) }

			const firstTime = (/** @type {{ id: string }} */ { id }) => !reported.has(id) && reported.add(id)
			const toMessage = (/** @type {any} */ { text, location }) => ({ text, location })
			const errors = result.errors.filter(firstTime)
			const own = result.reads.filter((/** @type {string} */ file) => !isThirdParty(file))
			const shared = {
				watchFiles: [...own, ...configFiles.map((file) => join(cwd, file)).filter((file) => existsSync(file))],
				// A missing import has no file to watch, so watch for it to appear.
				watchDirs: result.errors.length ? [...new Set(own.map(dirname))] : [],
				warnings: result.warnings
					.filter((/** @type {any} */ { file }) => !file || !isThirdParty(file))
					.filter(firstTime)
					.map(toMessage),
			}
			if (errors.length) return { ...shared, errors: errors.map(toMessage) }
			// Another import already reported this failure. A CommonJS stub keeps esbuild from
			// adding "No matching export" noise to a build that has failed anyway.
			if (result.errors.length) return { ...shared, contents: 'module.exports = {}', loader: 'js' }
			return { ...shared, contents: result.code, loader: 'js' }
		})

		build.onEnd(() => {
			if (manifestDirty && manifestPath) {
				manifestDirty = false
				const saved = Object.fromEntries(Object.entries(entries).map(([id, { code, ...entry }]) => [id, entry]))
				writeAtomically(manifestPath, JSON.stringify({ version: formatVersion, entries: saved }))
			}
			// A context that outlives its first build will be edited: have the compiler ready.
			if (pool.length === 0 && options.prefetch !== false) {
				setTimeout(() => !disposed && pool.length === 0 && startWorker(), 50).unref()
			}
		})

		build.onDispose(() => {
			disposed = true
			const abandoned = [...pool.flatMap(({ running }) => running), ...queue]
			for (const { thread } of pool.splice(0)) thread.terminate()
			queue = []
			for (const { id, resolve } of abandoned) resolve(failure('The build was disposed')(id))
		})
	},
})
