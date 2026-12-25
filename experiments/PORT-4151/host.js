/** Node host shared by the test, the benchmark and the demo: the real `solc` path next to the engine. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAbiEngine } from './src/engine.js'

const compilerRoot = fileURLToPath(new URL('../../packages/compiler/', import.meta.url))
const requireFromCompiler = createRequire(`${compilerRoot}package.json`)
const { resolveArtifactsSync } = await import(`${compilerRoot}dist/index.js`)
const resolveModule = requireFromCompiler('resolve')
const { keccak256 } = requireFromCompiler('@tevm/utils')

export const solc = requireFromCompiler('solc')
export const openzeppelin = realpathSync(resolve(compilerRoot, 'node_modules/@openzeppelin/contracts'))

const config = { remappings: {}, libs: [], jsonAsConst: [], debug: false, cacheDir: '.tevm', foundryProject: false }
const silent = { error() {}, warn() {}, info() {}, log() {} }

/** Today's path: `resolveArtifactsSync` from `@tevm/compiler`. `overlay` holds unsaved text. */
export const compileToday = (entry, overlay = new Map()) => {
	const fao = {
		readFileSync: (path, encoding) => overlay.get(path) ?? readFileSync(path, encoding),
		existsSync: (path) => overlay.has(path) || existsSync(path),
	}
	const log = console.log
	console.log = () => {}
	try {
		return resolveArtifactsSync(entry, resolve(entry, '..'), silent, config, false, false, fao, solc)
	} finally {
		console.log = log
	}
}

export const newEngine = (options = {}) =>
	createAbiEngine({
		readFile: (path) => readFileSync(path, 'utf8'),
		resolveImport: (importer, specifier) =>
			/^[./]/.test(specifier)
				? resolve(importer, '..', specifier)
				: resolveModule.sync(specifier, { basedir: resolve(importer, '..') }),
		keccak256: (text) => keccak256(new TextEncoder().encode(text)),
		...options,
	})
