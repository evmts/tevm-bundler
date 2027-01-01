// One timed run in a fresh process. Prints JSON with times, peak memory and a hash of the modules.
//   TEVM=<built checkout> [SOLC=<native solc>] node cases.mjs CASE EDIT ENTRY...
// CASE
//   today          the original bundler: every module compiles its whole import graph with WASM solc
//   today-cached   the same, with the disk cache that an earlier run left behind
//   improved-wasm  the current stack, but one compile for all entries, asking only for their output
//   improved-native  the same with the official native solc in place of WASM solc
//   solface        this experiment, one WebAssembly file
//   solface-exe    this experiment, native executable (SOLFACE=<path>)
// solface also reports `checkedMs`: when the background compile of a production build is done,
// with the native solc if SOLC is set and WASM solc otherwise.
// EDIT is a file to change between two rounds, or `-`. The second round regenerates that entry.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const [name, editFile, ...entries] = process.argv.slice(2)
const edit = name === 'today-cached' ? '-' : editFile // An edit would spoil the cache for the next run.
const { TEVM, SOLC, SOLFACE } = process.env
const load = (p) => import(`${TEVM}/packages/${p}/dist/index.js`)
const packages = createRequire(`${TEVM}/packages/unplugin/package.json`)

const original = async (keep) => {
	const [{ bundler }, { createCache }, { defaultConfig }] = [
		await load('base-bundler'),
		await load('bundler-cache'),
		await load('config'),
	]
	const solc = packages('solc')
	const fsp = fs.promises
	const fao = {
		existsSync: fs.existsSync,
		readFile: fsp.readFile,
		readFileSync: fs.readFileSync,
		writeFileSync: fs.writeFileSync,
		statSync: fs.statSync,
		stat: fsp.stat,
		mkdirSync: fs.mkdirSync,
		mkdir: fsp.mkdir,
		writeFile: fsp.writeFile,
		exists: async (p) => fs.existsSync(p),
	}
	const quiet = { error: console.error, warn() {}, info() {}, log() {} }
	const cwd = path.dirname(entries[0])
	const base = process.env.CACHE ?? '.'
	const cache = createCache(keep ? path.join(base, 'cache-kept') : fs.mkdtempSync(path.join(base, 'cache-')), fao, cwd)
	const b = bundler({ ...defaultConfig, remappings: {}, libs: [] }, quiet, fao, solc, cache, '@tevm/contract')
	return async (list) => {
		const out = {}
		for (const f of list) out[f] = (await b.resolveEsmModule(f, cwd, false, false)).code
		return out
	}
}

const improved = async (compile) => {
	const [{ moduleFactory }, { generateRuntime }] = [await load('resolutions'), await load('runtime')]
	const { runSync } = await import(
		createRequire(`${TEVM}/packages/runtime/package.json`).resolve('effect/Effect').replace('/cjs/', '/esm/')
	)
	return async (list) => {
		const text = new Map()
		const fao = {
			existsSync: fs.existsSync,
			readFileSync: (p) => {
				if (!text.has(p)) text.set(p, fs.readFileSync(p, 'utf8'))
				return text.get(p)
			},
		}
		const sources = {}
		for (const f of list) {
			if (f in sources) continue
			for (const [id, m] of runSync(moduleFactory(f, fao.readFileSync(f), {}, [], fao, true)))
				sources[id] = { content: m.code }
		}
		const outputSelection = Object.fromEntries(list.map((f) => [f, { '*': ['abi', 'userdoc'] }]))
		const output = JSON.parse(compile(JSON.stringify({ language: 'Solidity', sources, settings: { outputSelection } })))
		const failed = (output.errors ?? []).find((e) => e.severity === 'error')
		if (failed) throw new Error(failed.formattedMessage)
		const named = (f) =>
			Object.fromEntries(
				Object.entries(output.contracts[f]).map(([contractName, c]) => [contractName, { contractName, ...c }]),
			)
		return Object.fromEntries(list.map((f) => [f, runSync(generateRuntime(named(f), 'mjs', false, '@tevm/contract'))]))
	}
}

let check
const setup = {
	today: () => original(false),
	'today-cached': () => original(true),
	'improved-wasm': () => {
		const solc = packages('solc')
		return improved((input) => solc.compile(input))
	},
	'improved-native': () =>
		improved((input) => spawnSync(SOLC, ['--standard-json'], { input, encoding: 'utf8', maxBuffer: 2 ** 30 }).stdout),
	solface: async () => {
		const [{ createSolface }, { verify }] = [await import('../js/index.mjs'), await import('../js/verify.mjs')]
		const solface = createSolface(fs.readFileSync(new URL('../solface.wasm', import.meta.url)))
		check = async () => {
			const results = solface.generate(entries, { format: 'json' })
			const { errors, different } = await verify(results, solface.source, {
				solcPath: SOLC,
				solcModule: packages.resolve('solc'),
			})
			if (errors.length || different.length) throw new Error([...errors, ...different].join('\n'))
		}
		return async (list) => {
			const result = solface.generate(list)
			for (const [f, r] of Object.entries(result)) if (r.code === undefined) throw new Error(`${f}: ${r.reason}`)
			return Object.fromEntries(list.map((f) => [f, result[f].code]))
		}
	},
	'solface-exe': () => async (list) => {
		const run = spawnSync(
			SOLFACE,
			list.map((f) => `entry=${f}`),
			{ encoding: 'utf8', maxBuffer: 2 ** 30 },
		)
		const result = JSON.parse(run.stdout)
		return Object.fromEntries(list.map((f) => [f, result[f].code]))
	},
}[name]

const round = async (list) => {
	const t = performance.now()
	const out = await generate(list)
	const ms = performance.now() - t
	return { ms, out }
}
const generate = await setup()
const ready = performance.now() // since the process started
const first = await round(entries)
const hash = (out) =>
	createHash('sha256')
		.update(entries.map((f) => out[f] ?? '').join('\0'))
		.digest('hex')
		.slice(0, 16)
const result = { case: name, coldMs: ready + first.ms, workMs: first.ms, sha: hash(first.out) }
if (edit !== '-') {
	const before = fs.readFileSync(edit, 'utf8')
	const edits = []
	let last
	for (let i = 0; i < 3; i++) {
		fs.writeFileSync(edit, before.replace(/}\s*$/, `\n    function edited${i}(uint256 value) external {}\n}\n`))
		last = await round([edit])
		edits.push(last.ms)
	}
	fs.writeFileSync(edit, before)
	result.editMs = edits.sort((a, b) => a - b)[1]
	result.editSha = createHash('sha256').update(last.out[edit]).digest('hex').slice(0, 16)
}
if (check && process.env.CHECK) {
	const start = performance.now()
	await check()
	result.checkedMs = result.coldMs + performance.now() - start
}
console.log(JSON.stringify(result))
