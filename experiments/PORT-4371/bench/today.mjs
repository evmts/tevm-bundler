// node today.mjs <solc-output.json> <out-dir> <types>
// Today's design: the caller loads the compiler output and hands each source to the addon.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const [input, out, types] = process.argv.slice(2)
const { generateRuntimeJs } = createRequire(import.meta.url)(path.resolve(process.env.TEVM_RUNTIME_RS))
const document = JSON.parse(readFileSync(input, 'utf8'))
const { contracts } = document.output ?? document
for (const [source, module] of Object.entries(contracts)) {
	const json = JSON.stringify(module)
	const target = path.join(out, source)
	mkdirSync(path.dirname(target), { recursive: true })
	for (const type of types.split(',')) {
		const extension = type === 'dts' ? '.d.ts' : `.${type}`
		writeFileSync(target + extension, generateRuntimeJs(json, type, true, '@tevm/contract'))
	}
}
