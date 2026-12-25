/**
 * The strongest version of today's architecture that this experiment could construct without changing its approach:
 * the original pipeline, bundled to one file, with solc started only when the disk cache misses, and optionally with a
 * native solc in place of the WebAssembly one. `bench/build-best.mjs` bundles this file.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { bundler } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig, loadConfig } from '@tevm/config'
import { catchTag, runPromise, succeed } from 'effect/Effect'

const fao = {
	existsSync,
	readFile,
	readFileSync,
	writeFileSync,
	statSync,
	stat,
	mkdirSync,
	writeFile,
	mkdir,
	exists: (/** @type {string} */ p) =>
		access(p).then(
			() => true,
			() => false,
		),
}

/** @param {{ solcFrom: string, native?: string | undefined }} options */
export const best = async ({ solcFrom, native }) => {
	/** @type {any} */
	let wasm
	const solc = {
		// Known when bundling, so that computing a cache key does not start the compiler.
		version: () => process.env['SOLC_VERSION'],
		compile: (/** @type {string} */ input) => {
			if (native === undefined) return (wasm ??= createRequire(solcFrom)('solc')).compile(input)
			const run = spawnSync(native, ['--standard-json'], { input, encoding: 'utf8', maxBuffer: 1 << 28 })
			if (run.status !== 0) throw new Error(`native solc failed: ${run.error ?? run.stderr}`)
			return run.stdout
		},
	}
	const config = await runPromise(
		loadConfig(process.cwd()).pipe(catchTag('FailedToReadConfigError', () => succeed(defaultConfig))),
	)
	const pipeline = bundler(
		config,
		console,
		fao,
		/** @type {any} */ (solc),
		createCache(config.cacheDir, /** @type {any} */ (fao), process.cwd()),
		'@tevm/contract',
	)
	return async (/** @type {string} */ id) => (await pipeline.resolveEsmModule(id, process.cwd(), false, false)).code
}
