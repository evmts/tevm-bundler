import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireFrom, workspace } from './deps.js'
import { createSession } from './session.js'

const { getContractPath } = await workspace('base-bundler')
const { defaultConfig, loadConfig } = await workspace('config')
const { runPromise } = await import(
	new URL('../../../packages/base-bundler/node_modules/effect/dist/esm/Effect.js', import.meta.url).href
)

const { version: solcVersion } = requireFrom('packages/base-bundler')('solc/package.json')
const configFileNames = ['tevm.config.json', 'tsconfig.json', 'jsconfig.json', 'foundry.toml', 'remappings.txt']
const sidecars = ['.ts', '.js', '.mjs', '.cjs']

/**
 * Side-by-side alternative to `WebpackPluginTevm`. Emits the same modules, and
 * during a hot build also what lets a running app adopt an edited contract.
 */
export class LiveContractsPlugin {
	/** @param {{ live?: boolean, batch?: boolean, worker?: boolean }} [options] */
	constructor(options = {}) {
		this.options = options
		/** @type {ReturnType<typeof createSession> | undefined} */
		this.session = undefined
	}

	/** @param {import('webpack').Compiler} compiler */
	apply(compiler) {
		const live =
			this.options.live ??
			(compiler.options.plugins ?? []).some((plugin) => plugin?.constructor.name === 'HotModuleReplacementPlugin')
		const cwd = compiler.context
		const configFiles = configFileNames.map((name) => join(cwd, name))
		/** @type {Promise<ReturnType<typeof createSession>>} */
		let ready
		// Settings are read again for every build, like the current plugin does. solc keeps running.
		const begin = () => {
			ready = (async () => {
				const config = await runPromise(loadConfig(cwd)).catch((error) => {
					if (!/FailedToReadConfigError/.test(String(error?.stack ?? error))) throw error
					return defaultConfig
				})
				this.session ??= createSession({ ...this.options, config, cwd, live, contractPackage: getContractPath(cwd) })
				this.session.configure(config)
				return this.session
			})()
			// Reported by the loader for each contract that needs it.
			ready.catch(() => {})
		}
		compiler.options.module.rules.unshift({
			resource: (/** @type {string} */ file) =>
				file.endsWith('.sol') && !sidecars.some((extension) => existsSync(`${file}${extension}`)),
			type: 'javascript/auto',
			enforce: 'pre',
			use: [
				{
					loader: fileURLToPath(new URL('./loader.js', import.meta.url)),
					// webpack's persistent cache must not outlive a compiler upgrade.
					ident: `tevm-live-contracts-${solcVersion}-${live}`,
					options: { getSession: () => ready, live, configFiles },
				},
			],
		})
		if (live) {
			// A hot update that carries a failed module would throw inside the running app
			// and force a reload. Skipping it lets the app go from good build to good build.
			let builtOnce = false
			compiler.hooks.done.tap('LiveContracts', (stats) => {
				builtOnce ||= !stats.hasErrors()
			})
			compiler.hooks.shouldEmit.tap('LiveContracts', (compilation) =>
				builtOnce && compilation.getStats().hasErrors() ? false : undefined,
			)
			compiler.hooks.compilation.tap('LiveContracts', (compilation) => {
				compilation.hooks.shouldRecord.tap('LiveContracts', () =>
					builtOnce && compilation.getStats().hasErrors() ? false : undefined,
				)
			})
		}
		// Start warming solc up while webpack is still resolving the app.
		compiler.hooks.beforeRun.tap('LiveContracts', begin)
		compiler.hooks.watchRun.tap('LiveContracts', begin)
		compiler.hooks.shutdown.tapPromise('LiveContracts', async () => {
			await this.session?.close()
			this.session = undefined
		})
	}
}
