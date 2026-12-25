/**
 * One fresh process: how long from process start until every requested module's text is ready?
 * Run by bench.mjs with a JSON job; the current directory is the project.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const { variant, files, repo, best, native, edits = 0 } = JSON.parse(/** @type {string} */ (process.argv[2]))
const print = console.log
// The original reports on stdout; only the result line belongs there.
Object.assign(console, { log() {}, info() {}, warn() {} })
const url = (/** @type {string} */ p) => pathToFileURL(p).href

/** @type {(id: string) => Promise<string>} */
let load
/** When solc has agreed with every module that was asked for. @type {undefined | Promise<unknown>} */
let confirmed
/** @type {undefined | (() => Promise<unknown>)} */
let close
if (variant === 'today') {
	const { tevmUnplugin } = await import(url(`${repo}/packages/unplugin/dist/index.js`))
	const plugin = tevmUnplugin({})
	await plugin.buildStart.call({})
	load = (id) => plugin.load.call({ addWatchFile() {} }, id)
} else if (variant === 'best' || variant === 'best-native') {
	const module = await import(url(best))
	load = await module.best({
		solcFrom: `${repo}/packages/unplugin/`,
		native: variant === 'best-native' ? native : undefined,
	})
} else {
	const { solidity } = await import('../src/plugin.mjs')
	let open = files.length
	/** @type {PromiseWithResolvers<void>} */
	const agreed = Promise.withResolvers()
	confirmed = agreed.promise
	const plugin = solidity({
		original: () => Promise.reject(new Error('fell back')),
		solcFrom: `${repo}/packages/unplugin/`,
		log: (line) => {
			if (line.startsWith('REJECTED')) agreed.reject(new Error(line))
			if (line.startsWith('confirmed') && --open === 0) agreed.resolve()
		},
	})
	plugin.configResolved({ command: 'build' })
	plugin.buildStart()
	load = (id) => plugin.load.call({ addWatchFile() {} }, id)
	close = () => plugin.buildEnd(undefined)
}
const hash = createHash('sha256')
for (const file of files) hash.update(await load(file))
const ready = performance.now()
const rss = process.memoryUsage.rss()
const compiler = Object.keys(createRequire(import.meta.url).cache).some((name) => name.includes('soljson'))

await confirmed
const done = performance.now()

/** Edit the first file and ask for it again, as a dev server does after a save. */
const saves = []
if (edits > 0) {
	const [file] = files
	const text = readFileSync(file, 'utf8')
	for (let i = 0; i < edits; i++) {
		appendFileSync(file, `\n// edit ${i}\ncontract Added${i} { function f${i}(uint256 a) external {} }\n`)
		const from = performance.now()
		const code = await load(file)
		saves.push(performance.now() - from)
		if (!code.includes(`Added${i}`)) throw new Error('the edit is missing from the module')
	}
	writeFileSync(file, text)
}
await close?.()
print(JSON.stringify({ arch: process.arch, ready, rss, compiler, saves, done, sha: hash.digest('hex') }))
// No process.exit: the original writes its disk cache in the background, and cutting that short would leave it cold.
