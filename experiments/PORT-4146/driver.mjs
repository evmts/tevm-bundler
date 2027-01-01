/** Builds every entry of a project once in a fresh process, as a bundler start does, and prints one JSON line. */
import './hooks.mjs'
import { readFileSync } from 'node:fs'

const [variant, root, storeDir, upstream] = process.argv.slice(2)
const { createHash } = await import('node:crypto')
const { createVariant } = await import('./variants.mjs')
const entries = JSON.parse(readFileSync(`${root}/entries.json`, 'utf8'))
const silent = { ...console, error: () => {}, warn: () => {}, log: () => {} }

const started = performance.now()
const build = createVariant(variant, { root, storeDir: storeDir || undefined, upstream, logger: silent })
const code = {}
await Promise.all(
	entries.map(async (entry) => {
		const result = await build.resolveModule(entry, 'mjs', false, entry.endsWith('.s.sol'))
		code[entry] = createHash('sha256').update(result.code).digest('hex')
	}),
)
const buildMs = performance.now() - started
console.log(JSON.stringify({ compiles: build.stats.compiles, buildMs, code, store: build.store?.stats }))
