/**
 * One measured process: node bench/arm.mjs <today|improved|engine> <cold|warm|project|edit|tree> <file>...
 *
 *   today     the original bundler() with the solc WebAssembly build it ships with
 *   improved  the same bundler() with the native solc binary and without loading the WebAssembly one (improved/)
 *   engine    js/index.mjs
 *
 * `tree` writes declarations for every file of a directory that only uses relative imports. There the original packages
 * get one compiler call for everything, which is the best they can do when all entry points are known up front.
 *
 * Environment: TEVM (built checkout), SOLC (native binary), KECCAK (module), CACHE_DIR (only for warm).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadSelector, solidityFiles } from '../js/support.mjs'

const [arm, mode, ...files] = process.argv.slice(2)
const started = performance.now()
let run
let tree
if (arm === 'engine') {
	const { createImporter } = await import('../js/index.mjs')
	const importer = createImporter({ selector: await loadSelector(process.env.KECCAK) })
	run = (file, overlay) => importer.generate(file, 'mjs', '@tevm/contract', overlay).code
	tree = (files) =>
		files.map((file) => {
			try {
				return importer.generate(file, 'dts').code
			} catch (error) {
				if (error.message.startsWith('no contracts in')) return ''
				throw error
			}
		})
} else {
	if (arm === 'improved') await import('../improved/lazy-solc.mjs')
	const load = (name) => import(path.join(process.env.TEVM, 'packages', name, 'dist/index.js'))
	const [{ bundler }, { createCache }, { defaultConfig }] = await Promise.all(
		['base-bundler', 'bundler-cache', 'config'].map(load),
	)
	const solc =
		arm === 'today'
			? await (await load('solc')).createSolc('0.8.39')
			: (await import('../improved/native-solc.mjs')).nativeSolc(process.env.SOLC)
	// Without CACHE_DIR nothing is persisted, which spares the original its cache writes.
	const dry = { ...fs, existsSync: fs.existsSync, writeFileSync() {}, mkdirSync() {}, renameSync() {}, unlinkSync() {} }
	let changed = new Map()
	const files = {
		...(process.env.CACHE_DIR ? fs : dry),
		readFileSync: (file, encoding) => changed.get(file) ?? fs.readFileSync(file, encoding),
	}
	const logger = { ...console, warn() {} }
	const cacheDir = process.env.CACHE_DIR ?? path.join('/nonexistent', 'cache')
	const original = bundler(
		defaultConfig,
		logger,
		files,
		solc,
		createCache(cacheDir, files, process.cwd()),
		'@tevm/contract',
	)
	run = (file, overlay = new Map()) => {
		changed = overlay
		return original.resolveEsmModuleSync(file, process.cwd(), false, false).code
	}
	if (mode === 'tree') {
		const { generateRuntime } = await load('runtime')
		const { runSync } = await import(
			path.join(process.env.TEVM, 'packages/base-bundler/node_modules/effect/dist/esm/Effect.js')
		)
		tree = (files) => {
			const sources = Object.fromEntries(files.map((file) => [file, { content: fs.readFileSync(file, 'utf8') }]))
			const settings = { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } }
			const { contracts } = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })))
			return files.map((file) => {
				const names = Object.keys(contracts[file] ?? {}).sort()
				if (!names.length) return ''
				const artifacts = Object.fromEntries(
					names.map((name) => [name, { contractName: name, ...contracts[file][name] }]),
				)
				return runSync(generateRuntime(artifacts, 'dts', false, '@tevm/contract'))
			})
		}
	}
}
const ready = performance.now()
const hash = createHash('sha256')
const result = { arm, mode, readyMs: ready - started }
if (mode === 'edit') {
	const [entry, edited] = files
	const text = fs.readFileSync(edited, 'utf8')
	const times = []
	run(entry)
	for (let i = 0; i < 12; i++) {
		const next = text.replace(/\}\s*$/, `\n\tfunction added${i}() external {}\n}\n`)
		const from = performance.now()
		const code = run(entry, new Map([[edited, next]]))
		times.push(performance.now() - from)
		if (!code.includes(`function added${i}()`)) throw new Error('the edit is not in the result')
		hash.update(code)
	}
	result.editMs = times.sort((a, b) => a - b)[times.length >> 1]
} else if (mode === 'tree') for (const code of tree(solidityFiles(files[0]))) hash.update(code)
else for (const file of files) hash.update(run(file))
result.workMs = performance.now() - ready
result.sha256 = hash.digest('hex')
console.log(JSON.stringify(result))
