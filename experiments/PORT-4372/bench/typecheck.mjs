/**
 * Whole-project type checking, as in CI: one generated declaration per contract, one consumer that
 * calls up to three methods of each, checked by a fresh `tsc` process.
 *
 *   BASELINE_NODE=... node bench/typecheck.mjs [contracts=30] [runs=5]
 *   TSC=/path/to/typescript-7/native/tsc    to use the native TypeScript 7 executable
 *   RUNNER="qemu-aarch64 -L root node" ...  to run the compiler under another Node
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { loadavg } from 'node:os'
import path from 'node:path'
import { loadCorpus, root } from '../support/fixtures.mjs'
import { consumer } from '../support/project.mjs'
import { loadVariants, summary } from '../support/variants.mjs'

const COUNT = Number(process.argv[2] ?? 30)
const RUNS = Number(process.argv[3] ?? 5)
const tsc =
	process.env['TSC'] ??
	path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc')
const native = !/\bbin\/tsc$|\.js$/.test(tsc)
const runner = (process.env['RUNNER'] ?? (native ? '' : process.execPath)).split(' ').filter(Boolean)

const corpus = loadCorpus()
const names = Object.keys(corpus)
	.filter((name) => corpus[name].abi.some(({ type }) => type === 'function'))
	.sort((a, b) => corpus[b].abi.length - corpus[a].abi.length)
	.slice(0, COUNT)

mkdirSync(path.join(root, 'output'), { recursive: true })
const workspace = mkdtempSync(path.join(root, 'output', 'typecheck-'))
const projects = Object.entries(loadVariants()).map(([label, generate]) => {
	const directory = path.join(workspace, label)
	mkdirSync(directory)
	for (const name of names) writeFileSync(path.join(directory, `${name}.sol.d.ts`), generate(name, corpus[name]))
	writeFileSync(path.join(directory, 'use.ts'), consumer(corpus, names, 3))
	const compilerOptions = {
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		target: 'es2022',
		module: 'esnext',
		moduleResolution: 'bundler',
		types: [],
	}
	writeFileSync(path.join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions, files: ['use.ts'] }))
	return { label, directory, check: [], total: [], cpu: [], counters: {} }
})

const seconds = (text, field) => Number(new RegExp(`^${field}:\\s+([\\d.]+)`, 'm').exec(text)?.[1])
for (let run = 0; run < RUNS; run++) {
	for (let i = 0; i < projects.length; i++) {
		const project = projects[(run + i) % projects.length]
		// bash's `time` is the simplest way to include the CPU time of every thread of the compiler.
		const script = [...runner, tsc, '-p', project.directory, '--extendedDiagnostics']
		const { status, stdout, stderr } = spawnSync(
			'bash',
			['-c', 'TIMEFORMAT="cpu %U %S"; time "$@"', 'bash', ...script],
			{
				encoding: 'utf8',
				maxBuffer: 1 << 26,
			},
		)
		if (status !== 0) throw new Error(`${project.label}: ${stdout.slice(0, 2000)}${stderr.slice(0, 2000)}`)
		project.check.push(seconds(stdout, 'Check time'))
		project.total.push(seconds(stdout, 'Total time'))
		const [, user, system] = /^cpu ([\d.]+) ([\d.]+)$/m.exec(stderr)
		project.cpu.push(Number(user) + Number(system))
		project.counters = {
			types: seconds(stdout, 'Types'),
			instantiations: seconds(stdout, 'Instantiations'),
			memoryMB: Math.round(seconds(stdout, 'Memory used') / 1024),
		}
	}
}

const { stdout } = spawnSync('bash', ['-c', '"$@"', 'bash', ...runner, tsc, '--version'], { encoding: 'utf8' })
console.log(
	`${stdout.trim()}, ${names.length} contracts, ${RUNS} interleaved runs, seconds, load ${loadavg()[0].toFixed(1)}`,
)
console.table(
	Object.fromEntries(
		projects.map(({ label, check, total, cpu, counters }) => {
			const { median, p25, p75 } = summary(check)
			return [label, { check: median, p25, p75, total: summary(total).median, cpu: summary(cpu).median, ...counters }]
		}),
	),
)
