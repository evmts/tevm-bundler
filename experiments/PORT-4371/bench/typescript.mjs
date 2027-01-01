// node typescript.mjs <solc-output.json> <out-dir> <types>
// What the bundler plugins really run: the JavaScript generator in packages/runtime.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [input, out, types] = process.argv.slice(2)
// TEVM_RUNTIME is packages/runtime/src/index.js, EFFECT is the dist/esm/Effect.js it imports.
const { generateRuntime } = await import(pathToFileURL(process.env.TEVM_RUNTIME).href)
const { runSync } = await import(pathToFileURL(process.env.EFFECT).href)
const document = JSON.parse(readFileSync(input, 'utf8'))
const { contracts } = document.output ?? document
for (const [source, module] of Object.entries(contracts)) {
	const target = path.join(out, source)
	mkdirSync(path.dirname(target), { recursive: true })
	for (const type of types.split(',')) {
		const extension = type === 'dts' ? '.d.ts' : `.${type}`
		writeFileSync(target + extension, runSync(generateRuntime(module, type, true, '@tevm/contract')))
	}
}
