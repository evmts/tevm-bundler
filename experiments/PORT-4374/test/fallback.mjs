/**
 * withFallback in front of the real bundler(): node test/fallback.mjs --tevm <built checkout> --solc <native solc> --keccak <module>
 * Every method must return what the original returns, and only the requests that need a compiler may reach it.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { nativeSolc } from '../improved/native-solc.mjs'
import { createImporter, withFallback } from '../js/index.mjs'
import { loadSelector } from '../js/support.mjs'

const { values } = parseArgs({
	options: { tevm: { type: 'string' }, solc: { type: 'string' }, keccak: { type: 'string' } },
})
const load = (name) => import(path.join(values.tevm, 'packages', name, 'dist/index.js'))
const [{ bundler }, { defaultConfig }] = await Promise.all([load('base-bundler'), load('config')])
const solc = nativeSolc(values.solc)
let compiles = 0
const counted = {
	version: solc.version,
	compile: (input) => {
		compiles++
		return solc.compile(input)
	},
}
// A cache that never hits, so every request to the original compiles.
const cache = new Proxy({}, { get: (_, name) => (name.endsWith('Sync') ? () => undefined : async () => undefined) })
const fao = {
	readFileSync: fs.readFileSync,
	existsSync: fs.existsSync,
	readFile: fs.promises.readFile,
	exists: async (file) => fs.existsSync(file),
}
const original = bundler(defaultConfig, { ...console, error() {} }, fao, counted, cache, '@tevm/contract')
const importer = createImporter({ selector: await loadSelector(values.keccak) })
const combined = withFallback(importer, () => original, '@tevm/contract')
const file = fileURLToPath(new URL('fixtures/Market.sol', import.meta.url))
const cwd = process.cwd()

for (const method of ['resolveEsmModule', 'resolveCjsModule', 'resolveTsModule', 'resolveDts']) {
	const want = original[`${method}Sync`](file, cwd, false, false)
	const before = compiles
	const sync = combined[`${method}Sync`](file, cwd, false, false)
	const later = await combined[method](file, cwd, false, false)
	assert.equal(compiles, before, `${method} reached the compiler`)
	assert.equal(sync.code, want.code, method)
	assert.equal(later.code, want.code, method)
	assert.deepEqual(Object.keys(sync.modules).sort(), Object.keys(want.modules).sort(), method)
}
const want = original.resolveEsmModuleSync(file, cwd, false, true)
const before = compiles
const got = combined.resolveEsmModuleSync(file, cwd, false, true)
assert.equal(compiles, before + 1)
assert.equal(got.code, want.code)
assert.match(got.code, /"bytecode": "0x[0-9a-f]{100}/)
console.log('ok: four formats without the compiler, bytecode through it, same modules and same files to watch')
