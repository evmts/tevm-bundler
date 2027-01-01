/** The digest cache under the production bundler with real solc: never stale, never wrong, and reused after a checkout. */
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { available, loadHead } from '../bench/head.mjs'
import { createDigestCache } from '../src/digestCache.mjs'
import { openGraph } from '../src/index.mjs'
import { PRAGMA, tempDir, write } from './project.mjs'

const skip = available ? false : 'build the workspace or set TEVM_PACKAGES'
const head = available ? await loadHead() : /** @type {any} */ (undefined)
const logger = { error() {}, warn() {}, info() {}, log() {} }
// biome-ignore format: one record
const fao = { ...fs, readFile: fs.promises.readFile, writeFile: fs.promises.writeFile, exists: async (/** @type {string} */ p) => fs.existsSync(p), stat: fs.promises.stat, mkdir: fs.promises.mkdir, rename: fs.promises.rename }

/** @param {string} root @param {{ digest: boolean, during?: () => void, bytecode?: boolean }} options */
const bundle = (root, { digest, during, bytecode = false }) => {
	const inner = head.createCache('.tevm', fao, root)
	const dir = path.join(root, '.tevm')
	const cache = digest ? createDigestCache({ graph: openGraph({ root }), dir, inner }) : inner
	let compiles = 0
	const solc = Object.assign(Object.create(head.solc), {
		version: head.solc.version,
		compile: (/** @type {any[]} */ ...args) => {
			compiles++
			during?.()
			return head.solc.compile(...args)
		},
	})
	const bundler = head.bundler(head.defaultConfig, logger, fao, solc, cache, '@tevm/contract')
	const load = (entry = 'contracts/A.sol') => {
		const before = compiles
		const result = bundler.resolveEsmModuleSync(path.join(root, entry), root, false, bytecode)
		return { code: result.code, all: JSON.stringify(result), compiled: compiles > before }
	}
	return { load, cache }
}
const base = (/** @type {string} */ event) => `${PRAGMA}abstract contract Base { event ${event}(); }\n`
const project = () =>
	write(tempDir(), {
		'contracts/A.sol': `${PRAGMA}import {Base} from "kit/Base.sol";\ncontract A is Base { uint256 public value; }\n`,
		'node_modules/kit/Base.sol': base('Original'),
	})
const rewrite = (/** @type {string} */ file) => {
	fs.writeFileSync(file, fs.readFileSync(file))
	fs.utimesSync(file, 1, 1)
}

test('cold, warm, and production results are identical', { skip }, async () => {
	const root = project()
	const production = bundle(root, { digest: false }).load()
	const cold = bundle(root, { digest: true }).load()
	const warm = bundle(root, { digest: true }).load()
	assert.deepEqual([production.compiled, cold.compiled, warm.compiled], [true, true, false])
	assert.equal(cold.all, production.all)
	assert.equal(warm.all, production.all)
})

test('a fresh checkout reuses everything', { skip }, (t) => {
	const reused = [true, false].map((digest) => {
		const root = project()
		bundle(root, { digest }).load()
		for (const file of ['contracts/A.sol', 'node_modules/kit/Base.sol']) rewrite(path.join(root, file))
		return !bundle(root, { digest }).load().compiled
	})
	assert.equal(reused[0], true)
	t.diagnostic(`production cache reuses a fresh checkout: ${reused[1]}`)
})

test('a package that is shadowed later is not served from the cache', { skip }, (t) => {
	const fresh = [true, false].map((digest) => {
		const root = project()
		assert.match(bundle(root, { digest }).load().code, /Original/)
		write(root, { 'contracts/node_modules/kit/Base.sol': base('Shadow') })
		return /Shadow/.test(bundle(root, { digest }).load().code)
	})
	assert.equal(fresh[0], true)
	t.diagnostic(`production cache notices the shadowing file: ${fresh[1]}`)
})

test('an edit while solc runs is never cached under either version', { skip }, () => {
	const root = project()
	const file = path.join(root, 'node_modules/kit/Base.sol')
	const during = () => fs.writeFileSync(file, base('Edited'))
	const { load, cache } = bundle(root, { digest: true, during })
	assert.match(load().code, /Original/)
	assert.deepEqual(cache['stats'], { hits: 0, misses: 1, refused: 1 })
	const next = bundle(root, { digest: true }).load()
	assert.match(next.code, /Edited/)
	assert.equal(next.compiled, true)
})

test('damaged cache files cause a compilation, not an error or a wrong answer', { skip }, () => {
	const root = project()
	const expected = bundle(root, { digest: true }).load()
	for (const part of ['entries', 'texts']) {
		const dir = path.join(root, '.tevm', part)
		for (const name of fs.readdirSync(dir)) {
			const file = path.join(dir, name)
			const intact = fs.readFileSync(file, 'utf8')
			for (const damaged of ['', intact.slice(0, intact.length >> 1), intact.replace('Original', 'Tampered'), 'null']) {
				if (damaged === intact) continue
				fs.writeFileSync(file, damaged)
				const actual = bundle(root, { digest: true }).load()
				assert.equal(actual.all, expected.all, `${part}/${name}`)
				assert.equal(actual.compiled, true)
			}
			fs.writeFileSync(file, intact)
		}
	}
	assert.equal(bundle(root, { digest: true }).load().compiled, false)
})

test('compiler settings and bytecode requests are part of the key', { skip }, () => {
	const root = project()
	bundle(root, { digest: true }).load()
	const withBytecode = bundle(root, { digest: true, bytecode: true })
	assert.equal(withBytecode.load().compiled, true)
	assert.equal(bundle(root, { digest: true, bytecode: true }).load().compiled, false)
	assert.equal(bundle(root, { digest: true }).load().compiled, false)
})

test('another directory gets its own entry, because solc output depends on absolute paths', { skip }, () => {
	const [one, two] = [project(), project()]
	fs.cpSync(path.join(one, 'contracts'), path.join(two, 'contracts'), { recursive: true })
	const first = bundle(one, { digest: true, bytecode: true }).load()
	fs.cpSync(path.join(one, '.tevm'), path.join(two, '.tevm'), { recursive: true })
	const second = bundle(two, { digest: true, bytecode: true }).load()
	assert.equal(second.compiled, true)
	assert.notEqual(second.code, first.code)
	assert.ok(!second.all.includes(one))
})
