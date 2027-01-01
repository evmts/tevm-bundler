/**
 * Compares the engine with the original pipeline on real Solidity packages.
 *
 *   node test/differential.mjs --tevm <built checkout> --solc <native solc> --corpus <node_modules> [--out report.json]
 *     [--keccak <module>] [--cache <dir>] pkg...
 *
 * The oracle is the unmodified `@tevm/compiler` + `@tevm/runtime` code with upstream solc as the compiler.
 * A file counts as equal only when all four generated modules are byte-identical.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { nativeSolc } from '../improved/native-solc.mjs'
import { createImporter } from '../js/index.mjs'
import { loadSelector, solidityFiles, TEST_CODE } from '../js/support.mjs'
import { FORMATS, loadOriginal } from './original.mjs'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		tevm: { type: 'string' },
		solc: { type: 'string' },
		corpus: { type: 'string' },
		out: { type: 'string' },
		cache: { type: 'string' },
		keccak: { type: 'string' },
	},
})
const selector = await loadSelector(values.keccak)
const original = await loadOriginal(values.tevm, nativeSolc(values.solc), values.cache)

const total = {}
const details = []
let contracts = 0
for (const name of positionals) {
	const row = { equal: 0, different: 0, declined: 0, onlyNative: 0, onlyOriginal: 0, neither: 0 }
	const importer = createImporter({ selector })
	for (const file of solidityFiles(path.join(values.corpus, name), TEST_CODE)) {
		const want = original(file)
		let got
		try {
			got = { code: FORMATS.map((format) => importer.generate(file, format).code) }
		} catch (error) {
			got = { error }
		}
		const short = path.relative(values.corpus, file)
		let kind
		if (want.error !== undefined) kind = got.error ? 'neither' : 'onlyNative'
		else if (got.error) kind = got.error.code === 'TEVM_DECLINED' ? 'declined' : 'onlyOriginal'
		else kind = got.code.every((code, i) => code === want.code[i]) ? 'equal' : 'different'
		if (kind === 'equal') contracts += Object.keys(want.artifacts).length
		row[kind]++
		details.push({
			file: short,
			kind,
			original: want.error,
			native: got.error && `${got.error.code}: ${got.error.message}`,
		})
		if (kind === 'different') {
			const i = got.code.findIndex((code, k) => code !== want.code[k])
			const [a, b] = [want.code[i].split('\n'), got.code[i].split('\n')]
			const line = a.findIndex((text, k) => text !== b[k])
			console.log(
				`${short} [${FORMATS[i]}] line ${line + 1}\n  original: ${a[line]?.slice(0, 300)}\n  native:   ${b[line]?.slice(0, 300)}`,
			)
		}
	}
	for (const [k, v] of Object.entries(row)) total[k] = (total[k] ?? 0) + v
	console.log(name.padEnd(42), JSON.stringify(row))
}
console.log('TOTAL'.padEnd(42), JSON.stringify(total), `contracts in equal files: ${contracts}`)
if (values.out) writeFileSync(values.out, JSON.stringify({ total, contracts, details }, null, 1))
process.exitCode = total.different ? 1 : 0
