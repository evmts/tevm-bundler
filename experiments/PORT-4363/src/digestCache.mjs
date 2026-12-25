/**
 * An artifact cache for @tevm/base-bundler that is keyed by what the compiler would read, not by when files
 * were written. It implements the `Cache` interface of @tevm/bundler-cache, so it can be passed to
 * `bundler(config, logger, fao, solc, cache, contractPackage)` without changing any package.
 *
 * Layout: `<dir>/entries/<key>.json` holds one compilation without its sources. `<dir>/texts/<sha256>` holds
 * each source text once, however many entries import it. Both are immutable, so concurrent writers are safe.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const VERSION = 'solgraph-cache-1'
const sha256 = (/** @type {string | Buffer} */ data) => createHash('sha256').update(data).digest('hex')

let writes = 0
/** @param {string} file @param {string} content */
const publish = (file, content) => {
	if (existsSync(file)) return
	mkdirSync(path.dirname(file), { recursive: true })
	const temporary = `${file}.${process.pid}.${writes++}.tmp`
	writeFileSync(temporary, content)
	renameSync(temporary, file)
}

/**
 * @typedef {{ rawCode: string, code: string, [key: string]: unknown }} Module
 * @typedef {{ modules: Record<string, Module>, solcInput: { sources: Record<string, { content: string }> }, [key: string]: any }} Artifacts
 *
 * @param {object} options
 * @param {import('./index.mjs').Graph} options.graph
 * @param {string} options.dir
 * @param {Record<string, any>} options.inner The production cache. It keeps the generated .mjs and .d.ts files.
 * @returns {Record<string, any> & { stats: { hits: number, misses: number, refused: number } }}
 */
export const createDigestCache = ({ graph, dir, inner }) => {
	const stats = { hits: 0, misses: 0, refused: 0 }
	/** @type {Map<string, string>} */
	const texts = new Map()

	const readText = (/** @type {string} */ hash) => {
		let text = texts.get(hash)
		if (text === undefined) {
			text = readFileSync(path.join(dir, 'texts', hash), 'utf8')
			if (sha256(text) !== hash) throw new Error(`corrupt cache text ${hash}`)
			texts.set(hash, text)
		}
		return text
	}
	const writeText = (/** @type {string} */ text) => {
		const hash = sha256(text)
		if (!texts.has(hash)) publish(path.join(dir, 'texts', hash), text)
		texts.set(hash, text)
		return hash
	}

	/**
	 * Only the closure of `entry` is checked, on every call, so there is no window in which a stale answer is
	 * possible. The entry path is part of the key because solc output embeds absolute paths.
	 * @param {string} entry @param {string | undefined} fingerprint
	 */
	const locate = (entry, fingerprint) => {
		const snapshot = graph.refresh([entry])
		const digest = snapshot.digest(entry)
		const key = digest && sha256(JSON.stringify([VERSION, digest, entry, fingerprint ?? null]))
		return { snapshot, file: key && path.join(dir, 'entries', `${key}.json`) }
	}

	const readArtifactsSync = (/** @type {string} */ entry, /** @type {string} [fingerprint] */ fingerprint) => {
		const { file } = locate(entry, fingerprint)
		try {
			if (!file || !existsSync(file)) throw undefined
			const stored = readFileSync(file, 'utf8')
			const body = stored.slice(65)
			if (stored.slice(0, 64) !== sha256(body)) throw undefined
			/** @type {Artifacts} */
			const artifacts = JSON.parse(body)
			for (const module of Object.values(artifacts.modules)) {
				module.rawCode = readText(module.rawCode)
				module.code = readText(module.code)
			}
			for (const source of Object.values(artifacts.solcInput.sources)) source.content = readText(source.content)
			stats.hits++
			return artifacts
		} catch {
			// Absent, truncated, or altered: compile again.
			stats.misses++
			return undefined
		}
	}

	const writeArtifactsSync = (
		/** @type {string} */ entry,
		/** @type {Artifacts} */ artifacts,
		/** @type {string} */ fingerprint,
	) => {
		const { snapshot, file } = locate(entry, fingerprint)
		// Store only what the digest really describes: solc must have read exactly this closure. A file that was
		// edited while solc ran, or a resolver that disagrees with the graph, ends here and is never cached.
		const compiled = Object.entries(artifacts.modules ?? {})
		const closure = file ? snapshot.closure(entry) : []
		const exact =
			compiled.length === closure.length &&
			compiled.every(([id, module]) => snapshot.content(id) === sha256(module.rawCode))
		if (!file || !exact) {
			stats.refused++
			return ''
		}
		const body = JSON.stringify({
			...artifacts,
			modules: Object.fromEntries(
				compiled.map(([id, module]) => [
					id,
					{ ...module, rawCode: writeText(module.rawCode), code: writeText(module.code) },
				]),
			),
			solcInput: {
				...artifacts.solcInput,
				sources: Object.fromEntries(
					Object.entries(artifacts.solcInput.sources).map(([id, source]) => [
						id,
						{ ...source, content: writeText(source.content) },
					]),
				),
			},
		})
		publish(file, `${sha256(body)}\n${body}`)
		return file
	}

	return {
		...inner,
		stats,
		readArtifactsSync,
		readArtifacts: async (/** @type {string} */ entry, /** @type {string} */ fingerprint) =>
			readArtifactsSync(entry, fingerprint),
		writeArtifactsSync,
		writeArtifacts: async (
			/** @type {string} */ entry,
			/** @type {Artifacts} */ artifacts,
			/** @type {string} */ fingerprint,
		) => writeArtifactsSync(entry, artifacts, fingerprint),
	}
}
