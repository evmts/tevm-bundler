// Compares solface with the original generator and the official compiler on every Solidity file
// under some directories.
//   TEVM=<built checkout> SOLC=<native solc> node corpus.mjs [--formats] DIR...
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createSolface } from '../js/index.mjs'
import { solcInput } from '../js/verify.mjs'

const args = process.argv.slice(2)
const formats = args.includes('--formats') ? ['mjs', 'cjs', 'ts', 'dts'] : []
const { TEVM, SOLC, WASM, SOLC_VERSION = '0.8.39', SHOW = '3' } = process.env
let render
if (formats.length) {
	const { generateRuntime } = await import(`${TEVM}/packages/runtime/dist/index.js`)
	const { runSync } = await import(
		createRequire(`${TEVM}/packages/runtime/package.json`).resolve('effect/Effect').replace('/cjs/', '/esm/')
	)
	// `resolveArtifacts` adds the name before it hands compiler output to the generator.
	const named = (output) =>
		Object.fromEntries(Object.entries(output).map(([contractName, c]) => [contractName, { contractName, ...c }]))
	render = (output, format) => runSync(generateRuntime(named(output), format, false, '@tevm/contract'))
}
const walk = (dir) =>
	fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const p = path.join(dir, e.name)
		return e.isDirectory() ? walk(p) : e.name.endsWith('.sol') && e.isFile() ? [p] : []
	})
// Version pragmas are ignored on both sides, so that one compiler can judge every package.
const relax = (s) => s.replace(/pragma\s+solidity\s+[^;]*;/g, 'pragma solidity >=0.8.0;')

const total = {}
let shown = 0
for (const root of args.filter((a) => !a.startsWith('--'))) {
	const count = {}
	const add = (key, n = 1) => {
		count[key] = (count[key] ?? 0) + n
		total[key] = (total[key] ?? 0) + n
	}
	const solface = createSolface(fs.readFileSync(WASM ?? new URL('../solface.wasm', import.meta.url)))
	const options = { pragma: 'any', solc: SOLC_VERSION }
	const files = walk(path.resolve(root)).sort()
	add('files', files.length)
	const results = solface.generate(files, { ...options, format: 'json' })
	// Files with a missing import, or in a graph that this compiler rejects, have no reference.
	let live = files.filter((f) => !/: (cannot find import|cannot read)|escapes/.test(results[f].reason ?? ''))
	add('import missing', files.length - live.length)
	let output
	for (;;) {
		const input = solcInput(Object.fromEntries(live.map((f) => [f, results[f]])), solface.source)
		for (const s of Object.values(input.sources)) s.content = relax(s.content)
		const run = spawnSync(SOLC, ['--standard-json'], {
			input: JSON.stringify(input),
			encoding: 'utf8',
			maxBuffer: 2 ** 30,
		})
		output = JSON.parse(run.stdout)
		const errors = (output.errors ?? []).filter((e) => e.severity === 'error')
		if (!errors.length) break
		const bad = new Set(errors.map((e) => e.sourceLocation?.file))
		const next = live.filter((f) => !results[f].inputs.some((p) => bad.has(p)))
		if (next.length === live.length) throw new Error(errors[0].formattedMessage)
		add('rejected by solc', live.length - next.length)
		live = next
	}
	const modules = Object.fromEntries(formats.map((format) => [format, solface.generate(live, { ...options, format })]))
	for (const f of live) {
		const want = output.contracts?.[f]
		if (!want) {
			add(results[f].code === undefined ? 'no contract' : 'WRONG')
			continue
		}
		if (results[f].code === undefined) {
			add('sent to solc')
			console.log('  sent to solc', results[f].reason)
			continue
		}
		add('contracts', Object.keys(want).length)
		const same = results[f].code === JSON.stringify(want)
		add(same ? 'equal' : 'WRONG')
		if (!same && shown++ < +SHOW) console.log('  WRONG', f)
		for (const format of formats) {
			const equal = modules[format][f].code === render(want, format)
			add(equal ? `${format} equal` : `${format} WRONG`)
			if (!equal && shown++ < +SHOW) console.log('  WRONG', format, f)
		}
	}
	console.log(root, JSON.stringify(count))
}
console.log('TOTAL', JSON.stringify(total))
process.exitCode = Object.keys(total).some((k) => k.includes('WRONG')) ? 1 : 0
