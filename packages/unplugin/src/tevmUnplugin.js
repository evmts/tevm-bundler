import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { bundler, getContractPath } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig, loadConfig } from '@tevm/config'
import { createSolc, releases } from '@tevm/solc'
import { catchTag, logWarning, map, runPromise } from 'effect/Effect'
import defaultSolc from 'solc'
import { z } from 'zod'
import { fao } from './fao.js'

const defaultVersion = defaultSolc.version().slice(0, defaultSolc.version().indexOf('+'))

/**
 * @type {import("zod").ZodSchema<import('@tevm/solc').SolcVersions>}
 */
const compilerOptionValidator = z
	.union(
		/**
		 * @type {any}
		 */
		(Object.keys(releases).map((release) => z.literal(release))),
	)
	.default(defaultVersion)
	.describe(`Solc compiler version to use. Defaults to ${defaultVersion}}`)

/**
 * @typedef {import("zod").infer<typeof compilerOptionValidator>} CompilerOption
 */

const bundlers = {
	solc: bundler,
}
/**
 * Executable runtime sidecars that replace compiling `Contract.sol`.
 * `Contract.sol.d.ts` is only a declaration, so it must never suppress compilation.
 */
const runtimeSidecarExtensions = ['.ts', '.js', '.mjs', '.cjs']

/**
 * Finds the runtime sidecar a bundler must load in place of a Solidity file.
 * `loadInclude` skips these files, so an import left on the `.sol` path would be parsed as JavaScript.
 * @param {string} solidityPath
 * @returns {string | undefined}
 */
const findRuntimeSidecar = (solidityPath) => {
	if (!solidityPath.endsWith('.sol')) return undefined
	return runtimeSidecarExtensions
		.map((extension) => `${solidityPath}${extension}`)
		.find((sidecarPath) => fao.existsSync(sidecarPath))
}

/**
 * Resolves a Solidity import to a file path. Rollup and Vite resolve aliases and packages through
 * `context.resolve`. webpack and Rspack do not expose it, so only relative and absolute paths resolve there.
 * @param {{ resolve?: (id: string, importer: string | undefined, options: object) => Promise<{ id: string, external?: unknown } | null> } | undefined} context
 * @param {string} id
 * @param {string | undefined} importer
 * @param {object | undefined} options
 * @returns {Promise<string | undefined>}
 */
const resolveSolidityPath = async (context, id, importer, options) => {
	if (typeof context?.resolve === 'function') {
		const resolved = await context.resolve(id, importer, { ...options, skipSelf: true })
		return resolved && !resolved.external ? resolved.id : undefined
	}
	if (isAbsolute(id)) return id
	return /^\.\.?\//.test(id) && importer && isAbsolute(importer) ? resolve(dirname(importer), id) : undefined
}

const contractEntry = /^@?tevm\/contract$/

/** @param {string} path */
const inNodeModules = (path) => path.split(/[\\/]/).includes('node_modules')

/**
 * Importers outside the project cannot necessarily see its contract package.
 * Use a path boundary so sibling folders like app and app-shared stay distinct.
 * @param {string | undefined} importer
 * @param {string} cwd
 */
const needsProjectRuntime = (importer, cwd) => {
	if (!importer) return true
	if (inNodeModules(importer)) return false
	const path = relative(cwd, importer)
	return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
}

/**
 * Marks the nested `build.resolve` call so the esbuild resolver does not handle its own request.
 */
const nestedResolution = Symbol('tevm-nested-resolution')

/**
 * The part of esbuild's `PluginBuild` used here. esbuild is not a dependency of this package.
 * @typedef {{ importer: string, namespace: string, resolveDir: string, kind: string, pluginData?: unknown }} EsbuildResolveOptions
 * @typedef {{ path: string, namespace: string, external: boolean, errors: unknown[] }} EsbuildResolveResult
 * @typedef {(args: EsbuildResolveOptions & { path: string }) => Promise<{ path: string } | undefined>} EsbuildOnResolve
 * @typedef {{
 *   onResolve: (options: { filter: RegExp }, callback: EsbuildOnResolve) => void,
 *   resolve: (path: string, options: EsbuildResolveOptions) => Promise<EsbuildResolveResult>,
 * }} EsbuildResolver
 */

/**
 * esbuild cannot load a path returned from `resolveId`, because unplugin moves it out of the `file` namespace.
 * Use native resolution for runtime sidecars and the project's contract package instead.
 * @param {EsbuildResolver} build
 * @returns {void}
 */
const setupEsbuildResolvers = (build) => {
	build.onResolve({ filter: /\.sol$/ }, async ({ path, importer, namespace, resolveDir, kind, pluginData }) => {
		if (pluginData === nestedResolution) return undefined
		const resolved = await build.resolve(path, {
			importer,
			namespace,
			resolveDir,
			kind,
			pluginData: nestedResolution,
		})
		if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file') return undefined
		const sidecar = findRuntimeSidecar(resolved.path)
		return sidecar === undefined ? undefined : { path: sidecar }
	})
	// Delegate to esbuild from the project directory to keep its namespace,
	// export conditions, aliases and external settings intact.
	build.onResolve({ filter: contractEntry }, async ({ path, importer, namespace, kind, pluginData }) => {
		const resolveDir = process.cwd()
		if (pluginData === nestedResolution || !needsProjectRuntime(importer, resolveDir)) return undefined
		const resolved = await build.resolve(path, { importer, namespace, kind, resolveDir, pluginData: nestedResolution })
		return resolved.errors.length ? undefined : resolved
	})
}

/**
 * @type {import("unplugin").UnpluginFactory<{solc?: CompilerOption } | undefined, false>}
 */
export const tevmUnplugin = (options = {}, meta) => {
	// for current release we will hardcode this to solc
	const parsedSolcVersion = compilerOptionValidator.safeParse(options.solc)
	if (!parsedSolcVersion.success) {
		console.error(parsedSolcVersion.error)
		throw new Error(`Invalid solc compiler passed to Tevm plugin'`)
	}

	const bundler = bundlers.solc
	/**
	 * @type {(sources: Set<string>) => ReturnType<typeof bundler>}
	 */
	let createModuleResolver

	return {
		name: '@tevm/rollup-plugin',
		/**
		 * Make this plugin run before other plugins
		 * We do this so other plugins (specifically webpack ones) don't barf on the solidity imports
		 */
		enforce: 'pre',
		async buildStart() {
			const config = await runPromise(
				loadConfig(process.cwd()).pipe(
					catchTag('FailedToReadConfigError', () =>
						logWarning('Unable to find tevm.config.json. Using default config.').pipe(map(() => defaultConfig)),
					),
				),
			)
			const solcCache = createCache(config.cacheDir, fao, process.cwd())
			const contractPackage = getContractPath(process.cwd())
			const versionedSolc =
				parsedSolcVersion.data === defaultVersion ? defaultSolc : await createSolc(parsedSolcVersion.data)
			// Each load needs its own list of reads. Parallel compilations share
			// the compiler and cache but have different watch contexts.
			createModuleResolver = (sources) =>
				bundler(
					config,
					console,
					{
						...fao,
						readFile: (file, encoding) => {
							if (file.endsWith('.sol')) sources.add(file)
							return fao.readFile(file, encoding)
						},
					},
					versionedSolc,
					solcCache,
					contractPackage,
				)
		},
		loadInclude: (id) => {
			return id.endsWith('.sol') && !runtimeSidecarExtensions.some((extension) => fao.existsSync(`${id}${extension}`))
		},
		async resolveId(id, importer, resolveOptions) {
			if (meta?.framework === 'esbuild') return null
			if (contractEntry.test(id)) {
				const cwd = process.cwd()
				if (!needsProjectRuntime(importer, cwd)) return null
				// Let Rollup and Vite preserve host aliases and export conditions.
				const resolved = await /** @type {any} */ (this)?.resolve?.(id, join(cwd, 'package.json'), {
					...resolveOptions,
					skipSelf: true,
				})
				if (resolved) return resolved
				try {
					return createRequire(`${cwd}/`).resolve(id)
				} catch {
					return null
				}
			}
			if (id.endsWith('.sol')) {
				const solidityPath = await resolveSolidityPath(/** @type {any} */ (this), id, importer, resolveOptions)
				return (solidityPath && findRuntimeSidecar(solidityPath)) ?? null
			}
			return null
		},
		async load(id) {
			const resolveBytecode = id.endsWith('.s.sol')

			const sources = new Set()
			try {
				const resolver = createModuleResolver(sources)
				const { code, modules } = await resolver.resolveEsmModule(id, process.cwd(), false, resolveBytecode)
				// A cache hit can supply the entire graph without reading any source.
				for (const module of Object.values(modules)) sources.add(module.id)
				return code
			} finally {
				// A failed first compilation still needs to watch the imports it read.
				for (const source of sources) {
					if (!inNodeModules(source)) this.addWatchFile(source)
				}
			}
		},
		esbuild: { setup: (build) => setupEsbuildResolvers(/** @type {any} */ (build)) },
		...{ version: '0.11.2' },
	}
}
