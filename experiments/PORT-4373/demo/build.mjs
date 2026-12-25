// Bundles app.mjs with Rollup twice: with the original Tevm plugin, and with solface in front of it.
//   TEVM=<checkout with built packages> [SOLC=<native solc>] node build.mjs
// Needs @openzeppelin/contracts 5.6.1 in node_modules next to app.mjs or above it. Takes Rollup from
// packages/rollup of that checkout, or from ROLLUP=<path of rollup.js>.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fromSource } from '../js/plugin.mjs'

const { TEVM, SOLC, APP = path.dirname(fileURLToPath(import.meta.url)), WASM } = process.env
const at = (dir) => createRequire(`${TEVM}/${dir}/package.json`)
const { createUnplugin, tevmUnplugin } = await import(`${TEVM}/packages/unplugin/dist/index.js`)
const { rollup } = await import(pathToFileURL(process.env.ROLLUP ?? at('packages/rollup').resolve('rollup')).href)
const compiler = SOLC ? { solcPath: SOLC } : { solcModule: at('packages/unplugin').resolve('solc') }
const wasm = fs.readFileSync(WASM ?? new URL('../solface.wasm', import.meta.url))
process.chdir(APP)

const original = () => createUnplugin(tevmUnplugin).rollup()
/** Stands in for the contract package, so that the bundle runs without it. */
const contract = {
	name: 'contract',
	resolveId: (id) => (/^@?tevm\/contract$/.test(id) ? '\0contract' : null),
	load: (id) => (id === '\0contract' ? 'export const createContract = (c) => c' : null),
}
const quiet = async (work) => {
	const saved = { ...console }
	Object.assign(console, { warn() {}, error() {}, log() {} })
	try {
		return await work()
	} finally {
		Object.assign(console, saved)
	}
}
const build = async (plugin) => {
	const start = performance.now()
	let loaded = 0
	const timer = { name: 'timer', transform: () => void (loaded = performance.now() - start) }
	const { code } = await quiet(async () => {
		const bundle = await rollup({ input: 'app.mjs', plugins: [contract, plugin, timer] })
		return (await bundle.generate({ format: 'es' })).output[0]
	})
	return { code, loaded, total: performance.now() - start }
}

const today = await build(original())
const next = await build(fromSource(original(), { wasm, package: 'tevm/contract', ...compiler }))
for (const [name, r] of Object.entries({ 'original plugin': today, 'solface first': next }))
	console.log(
		`${name}: modules ready after ${r.loaded.toFixed(0)} ms, checked build after ${r.total.toFixed(0)} ms, ${r.code.length} bytes`,
	)
console.log(today.code === next.code ? 'The two bundles are identical.\n' : 'THE BUNDLES DIFFER\n')
process.exitCode = today.code === next.code ? 0 : 1
await import(`data:text/javascript,${encodeURIComponent(next.code)}`)

// A type error that solface does not notice. The background compile must still fail the build.
const file = path.resolve('contracts/Points.sol')
const text = fs.readFileSync(file, 'utf8')
fs.writeFileSync(file, text.replace('handedOut[day] += amount;', 'handedOut[day] += "amount";'))
for (const [name, plugin] of [
	['original plugin', original()],
	['solface first', fromSource(original(), { wasm, ...compiler })],
])
	console.log(
		`\nbroken contract, ${name}: ${await build(plugin).then(
			() => 'BUILD PASSED',
			(e) => `build fails: ${e.message.split('\n').slice(0, 2).join(' ').slice(0, 200)}`,
		)}`,
	)
fs.writeFileSync(file, text)
