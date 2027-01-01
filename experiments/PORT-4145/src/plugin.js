import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { bundler } from '../../../packages/base-bundler/dist/index.js'
import { bunFileAccesObject } from '../../../packages/bun/dist/index.js'
import solc from '../../../packages/bun/node_modules/solc/index.js'
import { createCache } from '../../../packages/bundler-cache/dist/index.js'
import { compileEvm } from './compile.js'
import { toBytes } from './engine.js'

const RUNTIME = new URL('./contract.js', import.meta.url).pathname

const COMPILER = createHash('sha256')
for (const file of ['compile.js', 'helpers.js', 'layout.js', 'wasm.js'])
	COMPILER.update(readFileSync(new URL(`./${file}`, import.meta.url)))
const COMPILER_ID = COMPILER.digest('hex')

/** Compiled modules are addressed by bytecode and compiler source, so they can never be stale. */
const cachedWasm = (cacheDir, code) => {
	const dir = join(resolve(cacheDir), 'wasm')
	const path = join(dir, `${createHash('sha256').update(COMPILER_ID).update(code).digest('hex')}.wasm`)
	try {
		const bytes = readFileSync(path)
		if (WebAssembly.validate(bytes)) return bytes
	} catch {}
	const { wasm } = compileEvm(code)
	mkdirSync(dir, { recursive: true })
	// Rename is atomic, so parallel test processes never see a partial file.
	const partial = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}`
	writeFileSync(partial, wasm)
	renameSync(partial, path)
	return wasm
}

/**
 * Side-by-side candidate for `bunPluginTevm`. It drives the same resolution, solc,
 * cache and code generation packages, always asks for bytecode, and appends a
 * `$native` export holding each contract compiled to WebAssembly.
 */
export const nativeSolidity = ({ config = {} } = {}) => ({
	name: 'tevm-native-solidity-experiment',
	setup(build) {
		const resolved = {
			remappings: {},
			libs: [],
			jsonAsConst: [],
			debug: false,
			foundryProject: false,
			cacheDir: '.tevm-native',
			...config,
		}
		const quiet = { ...console, warn() {} }
		const cache = createCache(resolved.cacheDir, bunFileAccesObject, process.cwd())
		const base = bundler(resolved, quiet, bunFileAccesObject, solc, cache, '@tevm/contract')
		build.onLoad({ filter: /\.sol$/ }, async ({ path }) => {
			const { code, solcOutput, modules } = await base.resolveEsmModule(path, process.cwd(), false, true)
			const contracts = solcOutput?.contracts?.[path] ?? {}
			if ('$native' in contracts) throw new Error('a contract named $native collides with the native export')
			const entries = Object.entries(contracts)
				.filter(([, c]) => c.evm?.deployedBytecode?.object)
				.map(([name, c]) => {
					// Library placeholders are not hex; such contracts keep only the ordinary export.
					const linked = /^[0-9a-f]*$/i.test(c.evm.deployedBytecode.object + c.evm.bytecode.object)
					if (!linked) return ''
					const wasm = cachedWasm(resolved.cacheDir, toBytes(c.evm.deployedBytecode.object))
					return `${JSON.stringify(name)}: $$native({ abi: ${JSON.stringify(c.abi)}, bytecode: '0x${c.evm.bytecode.object}', deployedBytecode: '0x${c.evm.deployedBytecode.object}', wasm: '${Buffer.from(wasm).toString('base64')}' }),`
				})
			return {
				contents: `${code}\nimport { native as $$native } from ${JSON.stringify(RUNTIME)};\nexport const $native = {\n${entries.join('\n')}\n};\n`,
				loader: 'js',
				watchFiles: Object.values(modules)
					.map(({ id }) => id)
					.filter((id) => !id.includes('node_modules')),
			}
		})
	},
})
