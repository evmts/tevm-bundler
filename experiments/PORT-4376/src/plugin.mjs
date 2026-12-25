/**
 * Vite and Rollup plugin. Same surface as @tevm/vite-plugin; that plugin is the fallback and loads only when needed.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { findContractPackage, readConfig } from './config.mjs'
import { createConfirmer, installedSolc, MODELLED_SOLC } from './confirm.mjs'
import { createEngine } from './engine.mjs'
import { slash } from './graph.mjs'

const SIDECARS = ['.ts', '.js', '.mjs', '.cjs']

/**
 * @typedef {object} PluginOptions
 * @property {() => Promise<any>} original loads the original `tevmUnplugin`
 * @property {string} [solcFrom] where to resolve `solc` from; defaults to the project directory
 * @property {boolean} [confirm] pass false to skip solc confirmation
 * @property {(line: string) => void} [log]
 */

/** @param {PluginOptions} options */
export const solidity = ({ original, solcFrom, confirm = true, log = () => {} }) => {
	const cwd = process.cwd()
	/** @type {ReturnType<typeof createEngine> | null} */
	let engine = null
	/** @type {Promise<any> | undefined} */
	let slow
	/** @type {any} */
	let server
	let serving = false

	const fallback = async (/** @type {string} */ id) => {
		slow ??= original().then(async (create) => {
			const plugin = create({})
			await plugin.buildStart.call({})
			return plugin
		})
		/** @type {string[]} */
		const files = []
		const code = await (await slow).load.call({ addWatchFile: (/** @type {string} */ f) => files.push(f) }, id)
		return { code, files }
	}

	return {
		name: 'port-4376-solidity',
		enforce: /** @type {const} */ ('pre'),
		configResolved(/** @type {any} */ config) {
			serving = config.command === 'serve'
		},
		configureServer(/** @type {any} */ s) {
			server = s
		},
		buildStart() {
			const config = readConfig(cwd)
			const contractPackage = findContractPackage(cwd)
			const from = solcFrom ?? `${cwd}/`
			const version = confirm ? installedSolc(from) : MODELLED_SOLC
			if (config === null) return log('original pipeline: configuration is outside what this experiment reads')
			if (contractPackage === null) return log('original pipeline: no contract package installed')
			if (version !== MODELLED_SOLC)
				return log(`original pipeline: solc is ${version ?? 'not installed'}, not ${MODELLED_SOLC}`)
			engine = createEngine({
				...config,
				contractPackage,
				fallback,
				...(confirm ? { confirmer: createConfirmer({ from, cacheDir: `${cwd}/.tevm/confirmed` }) } : {}),
				onVerdict: (v) => {
					log(`${v.ok ? 'confirmed' : 'REJECTED'} ${v.id}`)
					if (!v.ok && serving)
						server?.ws?.send({
							type: 'error',
							err: { message: v.message, stack: '', id: v.id, plugin: 'port-4376-solidity' },
						})
				},
			})
		},
		resolveId(/** @type {string} */ id, /** @type {string | undefined} */ importer) {
			// Generated modules import the contract package, which only has to be installed in the project itself.
			if (
				id.startsWith('@tevm/contract') &&
				!slash(importer ?? '').startsWith(slash(cwd)) &&
				!importer?.includes('node_modules')
			) {
				return createRequire(`${cwd}/`).resolve('@tevm/contract')
			}
			return null
		},
		async load(/** @type {string} */ id) {
			if (!id.endsWith('.sol') || SIDECARS.some((extension) => existsSync(id + extension))) return null
			const result =
				engine === null ? { ...(await fallback(id)), via: 'solc', reason: 'configuration' } : await engine.load(id)
			log(`${id} via ${result.via}${'reason' in result ? ` (${result.reason})` : ''}`)
			for (const file of result.files) if (!file.includes('node_modules')) /** @type {any} */ (this).addWatchFile(file)
			return result.code
		},
		/** A build ends only after solc has agreed with every module. A dev server reports disagreement as it learns of it. */
		async buildEnd(/** @type {Error | undefined} */ error) {
			if (engine === null) return
			try {
				if (error === undefined && !serving) await engine.settled()
			} finally {
				await engine.close()
			}
		},
	}
}
