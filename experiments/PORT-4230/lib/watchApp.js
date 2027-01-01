/** Runs a real webpack watch build and the app it produces, and applies updates like webpack-dev-server's client. */
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repoRoot, requireFrom, requireHoisted } from '../src/deps.js'
import { LiveContractsPlugin } from '../src/index.js'

const webpack = requireFrom('packages/webpack')('webpack')
const runtimePath = fileURLToPath(new URL('../src/runtime.js', import.meta.url))
let projects = 0

/** Projects live below packages/unplugin so that @tevm/contract resolves; tmp/ is ignored by git. */
export const createProject = async (/** @type {string} */ name, /** @type {string} */ template) => {
	const directory = join(repoRoot, 'packages/unplugin/tmp/port-4230', `${name}-${process.pid}-${projects++}`)
	await mkdir(directory, { recursive: true })
	if (template) await cp(template, directory, { recursive: true })
	await writeFile(join(directory, 'tevm.config.json'), '{}')
	await writeFile(join(directory, 'package.json'), '{"private":true}')
	return directory
}

const { WebpackPluginTevm } = await import(new URL('../../../packages/webpack/dist/index.js', import.meta.url).href)

export const engines = {
	/** The plugin that ships today. */
	current: () => new WebpackPluginTevm(),
	/** Today's one-compile-per-file design with its defects fixed. */
	improved: () => new LiveContractsPlugin({ live: false, batch: false, worker: false }),
	/** The persistent session. */
	session: () => new LiveContractsPlugin({ live: false }),
	/** The persistent session plus live swaps. */
	live: () => new LiveContractsPlugin({ live: true }),
}

export const createConfig = (
	/** @type {string} */ directory,
	/** @type {keyof typeof engines} */ engine,
	/** @type {string} */ entry,
	{ hot = true, cache = /** @type {any} */ ({ type: 'memory' }) } = {},
) => ({
	mode: 'development',
	devtool: false,
	context: directory,
	entry,
	target: 'async-node',
	cache,
	output: { path: join(directory, 'dist'), library: { type: 'commonjs2' } },
	resolve: { alias: { 'tevm-live': runtimePath } },
	// Third-party code is not what is measured.
	externals: Object.fromEntries(
		['@ethereumjs/evm', '@ethereumjs/util', 'viem', '@tevm/contract'].map((name) => [
			name,
			`commonjs ${requireHoisted.resolve(name)}`,
		]),
	),
	plugins: [engines[engine](), ...(hot ? [new webpack.HotModuleReplacementPlugin()] : [])],
	infrastructureLogging: { level: 'error' },
	watchOptions: { aggregateTimeout: 5 },
})

/** Builds once and returns webpack's stats. */
export const buildOnce = async (/** @type {any} */ config) => {
	const compiler = webpack(config)
	const stats = await new Promise((resolve, reject) =>
		compiler.run((/** @type {any} */ error, /** @type {any} */ result) => (error ? reject(error) : resolve(result))),
	)
	await new Promise((resolve) => compiler.close(resolve))
	return stats
}

export const watchApp = async (/** @type {any} */ config) => {
	const compiler = webpack(config)
	/** @type {any[]} */
	const builds = []
	/** What woke the watcher up for each build. @type {Set<string>[]} */
	const changes = []
	/** @type {(() => void)[]} */
	let listeners = []
	const watching = compiler.watch(config.watchOptions, (/** @type {any} */ error, /** @type {any} */ stats) => {
		changes.push(new Set(compiler.modifiedFiles))
		builds.push(error ? { hasErrors: () => true, toJson: () => ({ errors: [{ message: String(error) }] }) } : stats)
		for (const listener of listeners) listener()
		listeners = []
	})
	/** Waits for the first build, or the one that `file` triggers; undefined means the watcher never woke up. */
	const nextBuild = async (/** @type {number} */ count, timeout = 60_000, /** @type {string} */ file = '') => {
		const deadline = Date.now() + timeout
		for (let i = count; ; i++) {
			while (builds.length <= i) {
				if (Date.now() > deadline) return undefined
				await new Promise((resolve) => {
					listeners.push(() => resolve(undefined))
					setTimeout(resolve, 100)
				})
			}
			if (!file || changes[i]?.has(file)) return builds[i]
		}
	}
	/** Files written just before a watch starts can trigger one more build; let that pass. */
	const settle = async () => {
		let seen = -1
		while (seen !== builds.length) {
			seen = builds.length
			await new Promise((resolve) => setTimeout(resolve, 400))
		}
	}
	const load = () => {
		const require = createRequire(join(config.output.path, 'main.js'))
		const path = require.resolve('./main.js')
		delete require.cache[path]
		return require(path)
	}
	return {
		builds,
		nextBuild,
		settle,
		load,
		/**
		 * Writes a file, waits for webpack and applies the update.
		 * `reload` is what webpack-dev-server does when no module accepts it.
		 */
		edit: async (/** @type {string} */ file, /** @type {string} */ content, /** @type {any} */ app, timeout = 60_000) => {
			const count = builds.length
			const startedAt = performance.now()
			await writeFile(file, content)
			const stats = await nextBuild(count, timeout, file)
			if (!stats) return { outcome: 'not rebuilt', ms: performance.now() - startedAt }
			const builtMs = performance.now() - startedAt
			if (stats.hasErrors()) {
				return { outcome: 'error', ms: builtMs, errors: stats.toJson({ all: false, errors: true }).errors }
			}
			try {
				await app?.update()
				return { outcome: 'updated', ms: performance.now() - startedAt, builtMs }
			} catch (error) {
				return { outcome: 'reload', ms: performance.now() - startedAt, builtMs, reason: String(error) }
			}
		},
		close: () =>
			new Promise((resolve) => watching.close(() => compiler.close(resolve))),
	}
}
