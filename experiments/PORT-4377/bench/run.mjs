// Interleaved comparison of the generators on one input.
//
//   node bench/run.mjs <input.json> <variant,variant,...> <rounds> [-- <node command...>]
//
// The command after `--` selects the runtime that does the work, so a Linux machine can drive a 32-bit
// Windows Node. A failed run is reported as a result, not skipped.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const split = process.argv.indexOf('--')
const [input, variants, rounds = '1'] = process.argv.slice(2, split === -1 ? undefined : split)
const [command, ...prefix] = split === -1 ? [process.execPath] : process.argv.slice(split + 1)
const worker = join(dirname(fileURLToPath(import.meta.url)), 'worker.mjs')
// Set BENCH_OUT to reuse one output directory, because large inputs write hundreds of megabytes per run.
const out = process.env.BENCH_OUT ?? mkdtempSync(join(process.env.TMPDIR ?? dirname(input), 'port-4377-'))
// Relative paths mean the same thing to Linux and to a Windows runtime.
const local = (path) => relative(process.cwd(), path)

const results = new Map(variants.split(',').map((v) => [v, []]))
for (let round = 0; round < Number(rounds); round++) {
	for (const [variant, runs] of results) {
		const args = [...prefix, local(worker), variant, local(input), local(join(out, variant))]
		const { stdout, stderr, status, signal } = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
		const line = stdout.split('\n').find((l) => l.startsWith('{'))
		if (status === 0 && line) runs.push(JSON.parse(line))
		else {
			const text = `${stdout}\n${stderr}`
			const reason =
				/(?:Error: |Fatal |memory allocation|panicked|RangeError|ERR_)[^\n]{0,140}/.exec(text)?.[0] ??
				text.trim().slice(0, 160)
			runs.push({ failed: `exit ${status ?? signal}: ${reason}` })
		}
	}
}

const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1]
console.log(`input ${(statSync(input).size / 1e6).toFixed(1)} MB, ${rounds} interleaved rounds`)
for (const [variant, runs] of results) {
	const good = runs.filter((r) => !r.failed)
	if (good.length === 0) {
		console.log(JSON.stringify({ variant, failed: runs[0].failed, runs: runs.length }))
		continue
	}
	const ms = good.map((r) => r.ms)
	console.log(
		JSON.stringify({
			variant,
			host: good[0].host,
			ok: `${good.length}/${runs.length}`,
			medianMs: Math.round(middle(ms)),
			minMs: Math.round(Math.min(...ms)),
			maxMs: Math.round(Math.max(...ms)),
			medianCpuMs: Math.round(middle(good.map((r) => r.cpuMs))),
			peakMB: Math.round(middle(good.map((r) => r.peakMB))),
			modules: good[0].modules,
			outputMB: Number((good[0].bytes / 1e6).toFixed(1)),
			digest: [...new Set(good.map((r) => r.digest))].join(' '),
		}),
	)
}
