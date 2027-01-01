/** Loads the unmodified packages from a built checkout of the repository. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const FORMATS = ['mjs', 'cjs', 'ts', 'dts']

export const loadOriginal = async (checkout, solc, cacheDir) => {
	const load = (name) => import(path.join(checkout, 'packages', name, 'dist/index.js'))
	const [{ resolveArtifactsSync }, { generateRuntime }, { defaultConfig }] = await Promise.all([
		load('compiler'),
		load('runtime'),
		load('config'),
	])
	const { runSync } = await import(path.join(checkout, 'packages/base-bundler/node_modules/effect/dist/esm/Effect.js'))
	const fao = { existsSync, readFileSync }
	const quiet = { error() {}, warn() {}, info() {}, log() {} }
	const compile = (file) => {
		let first = ''
		const print = console.log // compiler errors go straight to the console
		console.log = (errors) => {
			first = errors?.find?.((e) => e.severity === 'error')?.message ?? ''
		}
		try {
			const { artifacts } = resolveArtifactsSync(
				file,
				path.dirname(file),
				quiet,
				defaultConfig,
				false,
				false,
				fao,
				solc,
			)
			return {
				artifacts,
				code: FORMATS.map((format) => runSync(generateRuntime(artifacts, format, false, '@tevm/contract'))),
			}
		} catch (error) {
			return { error: (first || String(error.message)).split('\n')[0] }
		} finally {
			console.log = print
		}
	}
	/** Modules for `file` in the order of FORMATS, or the reason there are none. */
	return (file) => {
		if (!cacheDir) return compile(file)
		const name = createHash('sha256')
			.update(`${solc.version()}\0${file}\0${readFileSync(file, 'utf8')}`)
			.digest('hex')
		const cached = path.join(cacheDir, `${name}.json`)
		if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8'))
		const result = compile(file)
		mkdirSync(cacheDir, { recursive: true })
		writeFileSync(cached, JSON.stringify(result))
		return result
	}
}
