/**
 * What the generator itself costs a build: a fresh Node process that loads it and generates the
 * declarations and the ESM module, for one contract and for the whole corpus with bytecode.
 *
 *   BASELINE_NODE=... node bench/load.mjs [runs=15]
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import path from 'node:path'
import { loadCorpus, PACKAGE, root } from '../support/fixtures.mjs'
import { summary } from '../support/variants.mjs'

const RUNS = Number(process.argv[2] ?? 15)
const generators = {
	floor: '',
	native: path.resolve(process.env['BASELINE_NODE'] ?? ''),
	resolved: path.join(root, 'src/index.cjs'),
}
const corpus = loadCorpus()
mkdirSync(path.join(root, 'output'), { recursive: true })
const workspace = mkdtempSync(path.join(root, 'output', 'load-'))
const workloads = { '1 contract': { ERC20: corpus.ERC20 }, [`${Object.keys(corpus).length} contracts`]: corpus }

const child = path.join(workspace, 'child.cjs')
writeFileSync(
	child,
	`const { readFileSync } = require('node:fs')
const [, , generator, input] = process.argv
const contracts = readFileSync(input, 'utf8')
const start = performance.now()
if (generator) {
	const { generateRuntimeJs } = require(generator)
	for (const kind of ['dts', 'mjs']) {
		if (generateRuntimeJs(contracts, kind, true, '${PACKAGE}').length < 100) throw new Error('No output')
	}
}
const generate = performance.now() - start
const { userCPUTime, systemCPUTime } = process.resourceUsage()
console.log(JSON.stringify({ generate, cpu: (userCPUTime + systemCPUTime) / 1000 }))
`,
)

for (const [label, contracts] of Object.entries(workloads)) {
	const input = path.join(workspace, `${Object.keys(contracts).length}.json`)
	writeFileSync(input, JSON.stringify(contracts))
	const samples = Object.keys(generators).map((name) => ({ name, wall: [], generate: [], cpu: [] }))
	for (let run = 0; run < RUNS; run++) {
		for (let i = 0; i < samples.length; i++) {
			const sample = samples[(run + i) % samples.length]
			const start = performance.now()
			const { status, stdout, stderr } = spawnSync(process.execPath, [child, generators[sample.name], input], {
				encoding: 'utf8',
			})
			const wall = performance.now() - start
			if (status !== 0) throw new Error(stderr)
			const { generate, cpu } = JSON.parse(stdout)
			sample.wall.push(wall)
			sample.generate.push(generate)
			sample.cpu.push(cpu)
		}
	}
	console.log(`\n${label}: ms, ${RUNS} interleaved fresh processes, load ${loadavg()[0].toFixed(1)}`)
	console.table(
		Object.fromEntries(
			samples.map(({ name, wall, generate, cpu }) => {
				const { median, p25, p75 } = summary(wall)
				return [
					name,
					{ process: median, p25, p75, 'load + generate': summary(generate).median, cpu: summary(cpu).median },
				]
			}),
		),
	)
}
