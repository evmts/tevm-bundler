// The original pipeline, loaded from a built copy of this workspace. Nothing here re-implements it.
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const loadOriginal = async (packages, cwd) => {
	const load = (file) => import(pathToFileURL(`${packages}/${file}`).href)
	const [{ bundler }, { loadConfig }, { moduleFactory }] = await Promise.all([
		load('base-bundler/dist/index.js'),
		load('config/dist/index.js'),
		load('resolutions/dist/index.js'),
	])
	const require = createRequire(`${packages}/base-bundler/package.json`)
	const wasmSolc = require('solc')
	const { runSync } = await import(pathToFileURL(require.resolve('effect/Effect')).href)
	// Four formats of one file send solc the same input. Remember the last few answers.
	const answers = new Map()
	const solc = {
		version: () => wasmSolc.version(),
		compile: (input) => {
			if (!answers.has(input)) {
				if (answers.size > 8) answers.clear()
				answers.set(input, wasmSolc.compile(input))
			}
			return answers.get(input)
		},
	}
	const fao = { ...fs, ...fsp, exists: async (path) => fs.existsSync(path) }
	const silent = { info() {}, log() {}, warn() {}, error() {} }
	const noCache = {
		readArtifactsSync: () => undefined,
		writeArtifactsSync: () => '',
		writeDtsSync: () => '',
		writeMjsSync: () => '',
	}
	const config = runSync(loadConfig(cwd))
	const resolver = bundler(config, silent, fao, solc, noCache, '@tevm/contract')
	const methods = {
		ts: resolver.resolveTsModuleSync,
		mjs: resolver.resolveEsmModuleSync,
		cjs: resolver.resolveCjsModuleSync,
		dts: resolver.resolveDtsSync,
	}
	const quietly = (fn) => {
		const { log } = console
		console.log = () => {}
		try {
			return fn()
		} finally {
			console.log = log
		}
	}
	return {
		version: wasmSolc.version(),
		generate: (file, format, bytecode) => quietly(() => methods[format](file, cwd, false, bytecode).code),
		/** Source name to the text solc receives. */
		sources: (file) => {
			const modules = runSync(
				moduleFactory(file, fs.readFileSync(file, 'utf8'), config.remappings, config.libs, fao, true),
			)
			return Object.fromEntries([...modules].map(([id, { code }]) => [id, code]))
		},
	}
}
