// Decides the open question of this experiment on a real Mac.
//
//   node tools/mac-check.mjs --sources <node_modules> --native <addon.node>
//
// Run it with x64 Node on an Intel Mac, and with x64 Node on Apple Silicon to cover Rosetta 2. The
// exit code is 0 if every criterion passes, 1 if one fails, and 2 if this machine cannot decide it.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { evaluate } from './criteria.mjs'
import { readMachO } from './macho.mjs'

const { values: options } = parseArgs({
	options: { native: { type: 'string' }, rounds: { type: 'string', default: '30' }, sources: { type: 'string' } },
})
const inconclusive = (reason) => {
	console.log(`INCONCLUSIVE: ${reason}`)
	process.exit(2)
}
const read = (command, ...args) => spawnSync(command, args, { encoding: 'utf8' }).stdout?.trim()

if (process.platform !== 'darwin' || process.arch !== 'x64') {
	inconclusive(`this needs x64 Node on macOS, and this is ${process.platform} ${process.arch}`)
}
if (!options.sources || !options.native) inconclusive('pass --sources and --native, as the README describes')
const translated = read('sysctl', '-in', 'sysctl.proc_translated') === '1'
console.log(
	`macOS ${read('sw_vers', '-productVersion')}, Node ${process.version}, ${translated ? 'Rosetta 2' : 'Intel'}`,
)

const native = path.resolve(options.native)
const x64 = readMachO(fs.readFileSync(native)).find(({ arch }) => arch === 'x64')
if (!x64) inconclusive(`${native} has no x64 slice`)
console.log(`native addon: ${Math.round(x64.bytes / 1024)} KB, needs macOS ${x64.minimumMacOS}, signed: ${x64.signed}`)

const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-')), 'graph.json')
const bench = fileURLToPath(new URL('../bench/graph.mjs', import.meta.url))
const tests = ['unit', 'differential', 'macho', 'criteria'].map((name) =>
	fileURLToPath(new URL(`../test/${name}.test.cjs`, import.meta.url)),
)
const parity = spawnSync(process.execPath, ['--test', ...tests], {
	env: {
		...process.env,
		PORT_4358_NATIVE: native,
		PORT_4358_SOURCES: path.join(path.resolve(options.sources), '@openzeppelin/contracts'),
	},
	stdio: 'inherit',
})
if (parity.status !== 0) {
	console.log('FAIL  the candidate returns the same graphs as the native addon')
	process.exit(1)
}
const timing = spawnSync(
	process.execPath,
	[bench, '--native', native, '--sources', options.sources, '--rounds', options.rounds, '--json', output],
	{ stdio: 'inherit' },
)
if (timing.status !== 0) inconclusive('the benchmark did not finish')

const report = JSON.parse(fs.readFileSync(output, 'utf8'))
const criteria = evaluate(report)
console.log()
for (const { criterion, passed } of criteria) console.log(`${passed ? 'PASS' : 'FAIL'}  ${criterion}`)
process.exitCode = criteria.every(({ passed }) => passed) ? 0 : 1
