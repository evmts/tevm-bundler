import { createRequire } from 'node:module'
import { dirname, isAbsolute, resolve } from 'node:path'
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

/**
 * Marks the nested `build.resolve` call so the esbuild resolver does not handle its own request.
 */
const sidecarResolution = Symbol('tevm-sidecar-resolution')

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
 * This native resolver redirects to the sidecar in the `file` namespace instead.
 * @param {EsbuildResolver} build
 * @returns {void}
 */
const setupEsbuildSidecars = (build) => {
	build.onResolve({ filter: /\.sol$/ }, async ({ path, importer, namespace, resolveDir, kind, pluginData }) => {
		if (pluginData === sidecarResolution) return undefined
		const resolved = await build.resolve(path, {
			importer,
			namespace,
			resolveDir,
			kind,
			pluginData: sidecarResolution,
		})
		if (resolved.errors.length > 0 || resolved.external || resolved.namespace !== 'file') return undefined
		const sidecar = findRuntimeSidecar(resolved.path)
		return sidecar === undefined ? undefined : { path: sidecar }
	})
}

/**
 * @type {import("unplugin").UnpluginFactory<{solc?: CompilerOption } | undefined, false>}
 */
export const tevmUnplugin = (options = {}, meta) => {
	/**
	 * @type {import("@tevm/config").ResolvedCompilerConfig}
	 */
	let config

	// for current release we will hardcode this to solc
	const parsedSolcVersion = compilerOptionValidator.safeParse(options.solc)
	if (!parsedSolcVersion.success) {
		console.error(parsedSolcVersion.error)
		throw new Error(`Invalid solc compiler passed to Tevm plugin'`)
	}

	const bundler = bundlers.solc
	/**
	 * @type {ReturnType<typeof bundler>}
	 */
	let moduleResolver

	return {
		name: '@tevm/rollup-plugin',
		/**
		 * Make this plugin run before other plugins
		 * We do this so other plugins (specifically webpack ones) don't barf on the solidity imports
		 */
		enforce: 'pre',
		async buildStart() {
			config = await runPromise(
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
			moduleResolver = bundler(config, console, fao, versionedSolc, solcCache, contractPackage)
		},
		loadInclude: (id) => {
			return id.endsWith('.sol') && !runtimeSidecarExtensions.some((extension) => fao.existsSync(`${id}${extension}`))
		},
		async resolveId(id, importer, resolveOptions) {
			// to handle the case where the import is coming from a node_module or a different workspace
			// we need to always point @tevm/contract to the local version
			if (
				id.startsWith('@tevm/contract') &&
				!importer?.startsWith(process.cwd()) &&
				!importer?.includes('node_modules')
			) {
				return createRequire(`${process.cwd()}/`).resolve('@tevm/contract')
			}
			if (id.endsWith('.sol') && meta?.framework !== 'esbuild') {
				const solidityPath = await resolveSolidityPath(/** @type {any} */ (this), id, importer, resolveOptions)
				return (solidityPath && findRuntimeSidecar(solidityPath)) ?? null
			}
			return null
		},
		async load(id) {
			const resolveBytecode = id.endsWith('.s.sol')

			const { code, modules } = await moduleResolver.resolveEsmModule(id, process.cwd(), false, resolveBytecode)
			Object.values(modules).forEach((module) => {
				if (module.id.includes('node_modules')) {
					return
				}
				this.addWatchFile(module.id)
			})
			return code
		},
		esbuild: { setup: (build) => setupEsbuildSidecars(/** @type {any} */ (build)) },
		...{ version: '0.11.2' },
	}
}
