// Shows that the differential fuzz can fail. Each mutant is a copy of ../src with one fault, and the fuzz
// must reject every one of them. The unchanged copy must pass.
//
//   node test/mutants.mjs <runtime-rs index.js>

import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const addon = resolve(process.argv[2])
const mutants = [
	['none', 'reader.mjs', '', ''],
	['escape parity across windows', 'reader.mjs', 'escaped = ((end - run) & 1) === 1', 'escaped = false'],
	['uppercase bytecode kept', 'emit.mjs', 'if (code.upper)', 'if (false)'],
	['odd-length bytecode accepted', 'reader.mjs', '|| (end - start) % 2 !== 0', ''],
	['placeholder accepted as hex', 'reader.mjs', 'kind & HEX_INVALID || ', ''],
	['0x prefix kept', 'reader.mjs', 'if (prefixed) this.pos += 2', ''],
	['UTF-16 name order', 'abi.mjs', 'isX === isY ? x - y : isX ? 1 : -1', 'x - y'],
	['ABI order kept', 'abi.mjs', 'items.sort((a, b) => byCodePoint(a.name, b.name))', 'items'],
	['anonymous flag ignored', 'emit.mjs', "item.type === 'event' && item.anonymous", 'false'],
	['name collision ignored', 'emit.mjs', "while (used.has(local)) local += '$'", ''],
	['types not validated', 'abi.mjs', '!isType(type)', 'false'],
	[
		'trailing data ignored',
		'contracts.mjs',
		'const contracts = readContractMap(reader)\n\treader.end()',
		'const contracts = readContractMap(reader)',
	],
]
let survived = 0
for (const [name, file, from, to] of mutants) {
	const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'port-4377-mutant-'))
	cpSync(join(root, 'src'), join(dir, 'src'), { recursive: true })
	cpSync(join(root, 'test/differential.mjs'), join(dir, 'test/differential.mjs'))
	const path = join(dir, 'src', file)
	const text = readFileSync(path, 'utf8')
	if (!text.includes(from)) throw new Error(`mutant ${name} no longer applies`)
	writeFileSync(path, text.replace(from, to))
	const { status } = spawnSync(process.execPath, [join(dir, 'test/differential.mjs'), addon, '3000', '7'], {
		stdio: 'ignore',
	})
	const ok = name === 'none' ? status === 0 : status !== 0
	if (!ok) survived++
	console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}: fuzz ${status === 0 ? 'passed' : 'rejected it'}`)
}
if (survived > 0) throw new Error(`${survived} of ${mutants.length} checks failed`)
