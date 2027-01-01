// Records what the original addon prints for golden/contracts.json.
//   node test/record-golden.cjs <runtime-rs index.js>
const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { generateRuntimeJs } = require(resolve(process.argv[2]))
const golden = join(__dirname, 'golden')
const input = readFileSync(join(golden, 'contracts.json'), 'utf8')
for (const format of ['mjs', 'ts', 'cjs', 'dts']) {
	writeFileSync(join(golden, `${format}.txt`), generateRuntimeJs(input, format, true, '@tevm/contract'))
}
