// Everything in this experiment that needs an Apple Silicon Mac, in one command:
//
//   node tools/verify-mac.mjs [--native <packages/resolutions-rs after `napi build`>] [--reference <packages/resolutions>]
//
// It installs the published addon and the OpenZeppelin contracts from npm in a new
// temporary directory, runs the tests on the real volume, and times the engines.
// It prints the decision thresholds with what was measured. Nothing is sent anywhere.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { inspect, problems } from './macho.mjs'

const { values: args } = parseArgs({ options: { native: { type: 'string' }, reference: { type: 'string' } } })
const experiment = fileURLToPath(new URL('..', import.meta.url))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'port-4357-mac-'))
const isMac = process.platform === 'darwin' && process.arch === 'arm64'
const native = args.native && path.resolve(args.native)
const checks = []
const check = (name, passed, detail) =>
	checks.push({ name, result: passed === undefined ? 'NOT MEASURED' : passed ? 'PASS' : 'FAIL', detail })

const run = (command, options, settings = {}) =>
	spawnSync(command, options, { encoding: 'utf8', maxBuffer: 2 ** 26, ...settings })
const install = (name, ...packages) => {
	const dir = path.join(work, name)
	fs.mkdirSync(dir)
	fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}')
	const { status, stderr } = run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', ...packages], {
		cwd: dir,
	})
	return { dir, failed: status === 0 ? undefined : stderr.trim().split('\n').at(-1) }
}

for (const tag of ['latest', 'next', 'rc']) {
	const { dir, failed } = install(`published-${tag}`, `@tevm/resolutions-rs@${tag}`)
	const { status, stderr } = run(process.execPath, ['-e', "require('@tevm/resolutions-rs')"], { cwd: dir })
	const line = stderr.split('\n').find((text) => text.startsWith('Error'))
	check(`published addon loads (${tag})`, failed === undefined && status === 0, failed ?? line ?? 'loaded')
}

const env = { ...process.env, ...(native && { NATIVE_ADDON: native }) }
const tests = fs.readdirSync(path.join(experiment, 'test')).filter((name) => name.includes('.test.'))
const suite = run(process.execPath, ['--test', ...tests.map((name) => path.join(experiment, 'test', name))], { env })
const count = (word) => Number(new RegExp(`^(?:#|ℹ) ${word} (\\d+)$`, 'm').exec(suite.stdout)?.[1])
check(
	'tests pass on this volume',
	suite.status === 0,
	`${count('pass')} passed, ${count('fail')} failed, ${count('skipped')} skipped`,
)
fs.writeFileSync(path.join(work, 'Case.sol'), '')
const ignoresCase = fs.existsSync(path.join(work, 'case.sol'))
check('the volume ignores case, so the spelling tests used it', ignoresCase, work)

const binary = native && path.join(native, 'tevm_resolutions_rs.darwin-arm64.node')
if (binary && fs.existsSync(binary)) {
	const found = problems(inspect(fs.readFileSync(binary)))
	check('the built addon is a valid arm64 binary', found.length === 0, found.join('; ') || 'no problems')
	if (isMac) check('codesign accepts it', run('codesign', ['--verify', '--strict', binary]).status === 0, binary)
}

const { dir: corpus, failed } = install('corpus', '@openzeppelin/contracts@5.6.1')
if (failed) check('benchmark', undefined, failed)
else {
	const options = [path.join(experiment, 'bench/graph.mjs'), '--corpus', corpus, '--work', path.join(work, 'generated')]
	if (native) options.push('--native', native)
	if (args.reference) options.push('--reference', path.resolve(args.reference))
	const report = JSON.parse(execFileSync(process.execPath, options, { maxBuffer: 2 ** 26 }).toString())
	console.log(JSON.stringify(report, null, '\t'))
	for (const [name, { graph, newProcess, afterOneEdit }] of Object.entries(report.workloads)) {
		const ratio = graph.native && graph.native.median / graph.portable.median
		check(
			`graph is no slower than native: ${name}`,
			ratio && ratio >= 1,
			ratio ? `${ratio.toFixed(2)}x` : 'pass --native',
		)
		const extra = newProcess.native && newProcess.portable.median - newProcess.native.median
		check(
			`new process loses at most 5 ms to native: ${name}`,
			extra && extra <= 5,
			extra ? `${extra.toFixed(1)} ms` : 'pass --native',
		)
		const { median } = afterOneEdit['portable update']
		check(`one edit takes under 1 ms: ${name}`, median < 1, `${median} ms`)
	}
}

console.table(checks)
if (!isMac) console.log(`This is ${process.platform}-${process.arch}. Only darwin-arm64 results decide the experiment.`)
process.exitCode =
	isMac && checks.every(({ name, result }) => name.startsWith('published') || result === 'PASS') ? 0 : 1
