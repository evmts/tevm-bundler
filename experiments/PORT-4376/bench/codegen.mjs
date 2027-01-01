/**
 * How much time could the native package save, if it were published and loaded? It replaces only the last step, turning
 * solc's artifacts into module text, so this compares that step alone with the compile that precedes it.
 *
 *   node bench/codegen.mjs <built checkout> <tevm_runtime_rs binary for this Node> [file.sol ...]
 *
 * The two generators do not produce the same text, so this compares cost only.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const [repo = '', binary = '', ...rest] = process.argv.slice(2).map((p) => path.resolve(p))
const url = (/** @type {string} */ p) => pathToFileURL(`${repo}/packages/${p}`).href
const { resolveArtifactsSync } = await import(url('compiler/dist/index.js'))
const { generateRuntime } = await import(url('runtime/dist/index.js'))
const effect = createRequire(`${repo}/packages/runtime/`)
const { runSync } = await import(
	pathToFileURL(path.join(path.dirname(effect.resolve('effect/package.json')), 'dist/esm/Effect.js')).href
)
const solc = createRequire(`${repo}/packages/unplugin/`)('solc')
/** @type {{ exports: any }} */
const native = { exports: {} }
process.dlopen(native, binary)

const governor = fileURLToPath(
	new URL('../node_modules/@openzeppelin/contracts/governance/Governor.sol', import.meta.url),
)
const quiet = { info() {}, warn() {}, error() {}, log() {} }
const middle = (/** @type {number[]} */ xs) => /** @type {number} */ (xs.toSorted((a, b) => a - b)[xs.length >> 1])
for (const file of rest.length > 0 ? rest : [governor]) {
	const compile = () =>
		resolveArtifactsSync(
			file,
			path.dirname(file),
			quiet,
			{ remappings: {}, libs: [] },
			false,
			false,
			{ readFileSync, existsSync },
			solc,
		).artifacts
	const artifacts = compile()
	const json = JSON.stringify(artifacts)
	/** @type {[number[], number[], number[]]} */
	const times = [[], [], []]
	for (let i = 0; i < 40; i++) {
		const steps = [
			i % 4 === 0 ? compile : () => {},
			() => runSync(generateRuntime(artifacts, 'mjs', false, '@tevm/contract')),
			() => native.exports.generateRuntimeJs(json, 'mjs', false, '@tevm/contract'),
		]
		steps.forEach((step, k) => {
			const from = performance.now()
			step()
			if (k > 0 || i % 4 === 0) times[/** @type {0} */ (k)].push(performance.now() - from)
		})
	}
	console.log(
		`${path.basename(file)}: compile ${middle(times[0]).toFixed(1)} ms, module text in JavaScript ${middle(times[1]).toFixed(2)} ms, in the native package ${middle(times[2]).toFixed(2)} ms`,
	)
}
