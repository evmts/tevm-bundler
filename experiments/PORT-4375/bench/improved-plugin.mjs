// The best improvement we found that keeps the current stack. It runs the original @tevm packages'
// own code, unmodified, with five changes a maintainer could ship without a new architecture:
//   1. a native static solc in place of the WASM build (native-solc.mjs)
//   2. solc output requested for the entry file only (native-solc.mjs)
//   3. solc processes side by side, one per CPU, instead of one compile blocking the next
//   4. a cache that trusts the content hash it already stores, instead of also requiring equal mtimes
//   5. the pipeline bundled into one tree-shaken file, so `effect` and friends load in one read
import { existsSync } from 'node:fs'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const shim = fileURLToPath(new URL('./native-solc.mjs', import.meta.url))

/** Bundles the original packages from a built workspace into `outfile`. Runs once, before any timing. */
export const bundlePipeline = async (esbuild, packages, outfile) => {
	const from = (name) => JSON.stringify(`${packages}/${name}/dist/index.js`)
	await esbuild.build({
		stdin: {
			contents: `
				export { bundler, getContractPath } from ${from('base-bundler')}
				export { createCache } from ${from('bundler-cache')}
				export { loadConfig } from ${from('config')}
				export { runSync } from 'effect/Effect'
				export { default as solc, NeedsSolc, withSolc } from ${JSON.stringify(shim)}`,
			resolveDir: join(packages, 'base-bundler'),
		},
		bundle: true,
		format: 'esm',
		platform: 'node',
		minify: true,
		// jsonc-parser's default entry is UMD, which cannot be bundled.
		mainFields: ['module', 'main'],
		outfile,
		banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
		plugins: [
			{
				name: 'lean',
				setup(build) {
					build.onResolve({ filter: /^solc$/ }, () => ({ path: shim }))
					// Only the separate `createCompiler` API needs these. Let tree shaking remove them.
					build.onResolve({ filter: /^solc-typed-ast$/ }, async ({ path, resolveDir, kind, pluginData }) => {
						if (pluginData === 'resolving') return undefined
						return { ...(await build.resolve(path, { resolveDir, kind, pluginData: 'resolving' })), sideEffects: false }
					})
				},
			},
		],
		logLevel: 'error',
	})
}

/** Returns (path, format, bytecode) => module, where format is 'Esm' or 'Ts'. */
export const createResolver = async (pipeline, cwd) => {
	const { bundler, getContractPath, createCache, loadConfig, runSync, solc, NeedsSolc, withSolc } = await import(
		pathToFileURL(pipeline).href
	)
	const config = runSync(loadConfig(cwd))
	const withoutMtime = ({ size }) => ({ mtimeMs: 0, size })
	const fao = {
		...fs,
		...fsp,
		exists: async (path) => existsSync(path),
		stat: async (path) => withoutMtime(await fsp.stat(path)),
		statSync: (path) => withoutMtime(fs.statSync(path)),
	}
	// The first attempt at each uncached file stops where solc is needed. That is not an error. A real
	// one still reaches the caller, because the pipeline throws it after logging it.
	const error = (message) => {
		if (!(message instanceof NeedsSolc || /^there was an error in tevm plugin/.test(message))) console.error(message)
	}
	const logger = { ...console, error, warn: () => {} }
	const resolver = bundler(config, logger, fao, solc, createCache(config.cacheDir, fao, cwd), getContractPath(cwd))
	return (path, format, bytecode) => withSolc(() => resolver[`resolve${format}Module`](path, cwd, false, bytecode))
}

export const improvedPlugin = (pipeline) => ({
	name: 'improved-current-stack',
	setup(build) {
		const cwd = process.cwd()
		let resolver
		build.onLoad({ filter: /\.sol$/ }, async ({ path }) => {
			resolver ??= createResolver(pipeline, cwd)
			const { code, modules } = await (await resolver)(path, 'Esm', path.endsWith('.s.sol'))
			const watchFiles = Object.keys(modules).filter((id) => !id.includes('node_modules'))
			return { contents: code, resolveDir: cwd, watchFiles }
		})
	},
})
