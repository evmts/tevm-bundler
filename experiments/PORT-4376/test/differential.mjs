/**
 * Compares final module text with the original bundler for every .sol file below the given directories.
 *
 *   node test/differential.mjs --repo <built tevm-bundler checkout> [--remappings file.json] [--shard k/n] <dir or file>...
 *
 * Exit code 1 on any difference. Files where the front end abstains count separately, because the user then gets the
 * original's output anyway, and so do files that solc rejects although the front end answered. Background confirmation
 * exists for those, so each of them is confirmed at the end and has to be refused.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createConfirmer } from '../src/confirm.mjs'
import { createEngine } from '../src/engine.mjs'

const args = process.argv.slice(2)
const option = (/** @type {string} */ name) => {
	const at = args.indexOf(`--${name}`)
	return at === -1 ? undefined : args.splice(at, 2)[1]
}
const repo = path.resolve(option('repo') ?? '../..')
const remappingsFile = option('remappings')
const [shard = 0, shards = 1] = (option('shard') ?? '0/1').split('/').map(Number)
const load = (/** @type {string} */ name) => import(pathToFileURL(`${repo}/packages/${name}/dist/index.js`).href)
const { bundler } = await load('base-bundler')
const solc = createRequire(`${repo}/packages/unplugin/`)('solc')

/** @param {string} p @returns {string[]} */
const walk = (p) => {
	const s = statSync(p)
	if (s.isFile()) return p.endsWith('.sol') ? [p] : []
	return s.isDirectory() ? readdirSync(p).flatMap((name) => walk(path.join(p, name))) : []
}
const files = args.flatMap((p) => walk(path.resolve(p))).filter((_, i) => i % shards === shard)
const remappings = remappingsFile ? JSON.parse(readFileSync(remappingsFile, 'utf8')) : {}

/** @type {string[]} */
const complaints = []
const quiet = { info() {}, warn() {}, log() {}, error: (/** @type {string} */ m) => complaints.push(String(m)) }
const fao = {
	readFileSync,
	existsSync,
	readFile: async (/** @type {string} */ p) => readFileSync(p, 'utf8'),
	exists: async (/** @type {string} */ p) => existsSync(p),
}
const noCache = { readArtifactsSync() {}, writeArtifactsSync() {}, writeDtsSync() {}, writeMjsSync() {} }
const original = bundler(
	{ remappings, libs: [], jsonAsConst: [], debug: false },
	quiet,
	fao,
	solc,
	noCache,
	'@tevm/contract',
)
const engine = createEngine({ remappings, fallback: () => Promise.reject(new Error('unused')) })

const kinds = /** @type {const} */ ({
	mjs: 'resolveEsmModuleSync',
	cjs: 'resolveCjsModuleSync',
	ts: 'resolveTsModuleSync',
	dts: 'resolveDtsSync',
})
const count = {
	files: files.length,
	answered: 0,
	identical: 0,
	different: 0,
	'rejected by solc': 0,
	'and refused on confirmation': 0,
	abstained: 0,
}
/** @type {string[]} */
const rejected = []
/** @type {Record<string, number>} */
const reasons = {}
const log = console.log
for (const file of files) {
	const mine = Object.keys(kinds).map((type) => engine.tryLoad(file, /** @type {any} */ (type)))
	const first = /** @type {any} */ (mine[0])
	if ('abstained' in first) {
		count.abstained++
		// Abstaining costs nothing where the original has no module to offer either.
		let outcome = 'original fails too'
		console.log = () => {}
		try {
			const { code } = original.resolveEsmModuleSync(file, path.dirname(file), false, file.endsWith('.s.sol'))
			outcome = code.startsWith('// there were no artifacts') ? 'nothing to import' : 'original works'
		} catch {
		} finally {
			console.log = log
		}
		const reason = `${first.abstained.split(':')[0]}, ${outcome}`
		reasons[reason] = (reasons[reason] ?? 0) + 1
		continue
	}
	count.answered++
	/** @type {string[]} */
	let theirs
	console.log = () => {}
	try {
		theirs = Object.values(kinds).map((method) => original[method](file, path.dirname(file), false, false).code)
	} catch {
		count['rejected by solc']++
		rejected.push(file)
		log(`rejected by solc: ${file}`)
		continue
	} finally {
		console.log = log
	}
	if (theirs.every((code, i) => code === /** @type {any} */ (mine[i]).code)) count.identical++
	else {
		count.different++
		log(`DIFFERENT: ${file}`)
	}
}
const confirmer = createConfirmer({ from: `${repo}/packages/unplugin/` })
for (const file of rejected) {
	const checked = createEngine({ remappings, confirmer, fallback: () => Promise.reject(new Error('unused')) })
	checked.tryLoad(file)
	await checked.settled().then(
		() => log(`NOT REFUSED: ${file}`),
		() => count['and refused on confirmation']++,
	)
}
await confirmer.close()
log(JSON.stringify({ ...count, reasons }))
process.exitCode =
	count.different === 0 && count.answered > 0 && count['and refused on confirmation'] === rejected.length ? 0 : 1
