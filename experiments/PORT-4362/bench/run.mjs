#!/usr/bin/env node
// Interleaved comparison of engines in fresh processes.
//
//   node run.mjs --runner <command that runs Node> --rounds 25 --first <file.sol> --project <directory> \
//     <name>=<engine module> <name>=<engine module>...
//
// Paths are passed to the runner as given. Prints medians with the 10th and 90th percentiles.
import { spawnSync } from 'node:child_process'
import { loadavg } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		runner: { type: 'string', default: process.execPath },
		rounds: { type: 'string', default: '25' },
		script: { type: 'string', default: join(dirname(fileURLToPath(import.meta.url)), 'one.cjs') },
		first: { type: 'string', multiple: true, default: [] },
		project: { type: 'string', multiple: true, default: [] },
	},
})
const engines = positionals.map((text) => text.split('='))
const workloads = [...values.first.map((path) => ['first', path]), ...values.project.map((path) => ['project', path])]
const [command, ...prefix] = values.runner.split(' ')
const rounds = Number(values.rounds)
const load = loadavg()[0]

const samples = {}
for (let round = 0; round < rounds; round++) {
	for (const [kind, target] of workloads) {
		// Rotate the order, so no engine always runs after the same neighbour.
		for (let n = 0; n < engines.length; n++) {
			const [name, path] = engines[(n + round) % engines.length]
			const { stdout, stderr } = spawnSync(command, [...prefix, values.script, path, kind, target], {
				encoding: 'utf8',
			})
			const line = stdout.trim().split('\n').at(-1)
			if (!line?.startsWith('{')) throw new Error(`${name}: ${stderr}`)
			const key = `${kind} ${target.split('/').slice(-2).join('/')}`
			for (const [metric, value] of Object.entries(JSON.parse(line))) {
				samples[key] ??= {}
				samples[key][metric] ??= {}
				samples[key][metric][name] ??= []
				samples[key][metric][name].push(value)
			}
		}
	}
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
const show = (list) => {
	if (list.some((value) => typeof value === 'string'))
		return `FAILED: ${list.find((value) => typeof value === 'string')}`
	const sorted = [...list].sort((a, b) => a - b)
	const digits = sorted.at(-1) >= 100 ? 0 : 2
	return `${quantile(sorted, 0.5).toFixed(digits)} (${quantile(sorted, 0.1).toFixed(digits)}-${quantile(sorted, 0.9).toFixed(digits)})`
}
console.log(
	`n=${rounds} per cell, median (p10-p90), load average ${load.toFixed(1)} before and ${loadavg()[0].toFixed(1)} after`,
)
for (const [workload, metrics] of Object.entries(samples)) {
	console.log(
		`\n${workload}\n| metric | ${engines.map(([name]) => name).join(' | ')} |\n| --- |${engines.map(() => ' ---: |').join('')}`,
	)
	for (const [metric, byEngine] of Object.entries(metrics)) {
		console.log(`| ${metric} | ${engines.map(([name]) => (byEngine[name] ? show(byEngine[name]) : '')).join(' | ')} |`)
	}
}
