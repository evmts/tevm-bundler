// What the package under study would add if its binary were published: its codegen against the
// JavaScript codegen it would replace, in one process. usage: node native-binding.mjs INDEX_JS
// INDEX_JS is packages/runtime-rs/index.js with a built tevm_runtime_rs.linux-x64-musl.node beside it.
import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const { PORT_PACKAGES, PORT_PROJECT, TEVMC, TEVMC_SOLC } = process.env
const { generateRuntimeJs } = createRequire(import.meta.url)(process.argv[2])
const { generateRuntime } = await import(pathToFileURL(`${PORT_PACKAGES}/runtime/dist/index.js`).href)
const require = createRequire(`${PORT_PACKAGES}/base-bundler/package.json`)
const { runSync } = await import(pathToFileURL(require.resolve('effect/Effect')).href)

const inputs = globSync('src/**/*.sol', { cwd: PORT_PROJECT }).map((file) => {
	const input = spawnSync(TEVMC, ['input', join(PORT_PROJECT, file), PORT_PROJECT], { encoding: 'utf8' }).stdout
	const { stdout } = spawnSync(TEVMC_SOLC, ['--standard-json'], { input, encoding: 'utf8', maxBuffer: 1 << 28 })
	const own = JSON.parse(stdout).contracts[join(PORT_PROJECT, file)]
	return Object.fromEntries(
		Object.entries(own).map(([contractName, { abi, userdoc, evm }]) => [contractName, { contractName, abi, userdoc, evm }]),
	)
})
const arms = {
	js: (artifacts) => runSync(generateRuntime(artifacts, 'mjs', true, '@tevm/contract')),
	native: (artifacts) => generateRuntimeJs(JSON.stringify(artifacts), 'mjs', true, '@tevm/contract'),
}
const samples = { js: [], native: [] }
for (let round = 0; round < 60; round++) {
	for (const name of round % 2 ? ['js', 'native'] : ['native', 'js']) {
		const started = performance.now()
		for (const artifacts of inputs) arms[name](artifacts)
		if (round >= 10) samples[name].push(performance.now() - started)
	}
}
for (const [name, list] of Object.entries(samples)) {
	list.sort((a, b) => a - b)
	console.log(`${name}: ${inputs.length} modules in ${list[25].toFixed(2)} ms median (${list[0].toFixed(2)}-${list.at(-1).toFixed(2)}, n=50)`)
}
const importable = async (code) => {
	const text = code.replace(/^import .*$/m, 'const createContract = (c) => c')
	return (await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`)).artifacts
}
let same = 0
for (const artifacts of inputs) if (arms.js(artifacts) === arms.native(artifacts)) same++
console.log(`identical output: ${same} of ${inputs.length}`)
const [js, native] = await Promise.all([importable(arms.js(inputs[0])), importable(arms.native(inputs[0]))])
const [name] = Object.keys(js)
console.log(`artifacts.${name} keys, js: ${Object.keys(js[name])}; native: ${Object.keys(native[name])}`)
