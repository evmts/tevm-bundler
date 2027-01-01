// Runs every case in a fresh process, interleaved, and prints medians.
//   TEVM=... SOLC=... SOLFACE=... node run.mjs [--rounds N] [--cases a,b] [--edit FILE] [--json OUT] ENTRY...
// NODE overrides the command that runs a case, for example an emulator followed by node.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { loadavg } from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const option = (name, fallback) => {
	const i = args.indexOf(`--${name}`)
	return i < 0 ? fallback : args.splice(i, 2)[1]
}
const rounds = +option('rounds', '7')
const cases = option('cases', 'today,today-cached,improved-wasm,improved-native,solface,solface-exe').split(',')
const edit = option('edit', '-')
const json = option('json')
const command = (process.env.NODE ?? process.execPath).split(' ')
const script = fileURLToPath(new URL('./cases.mjs', import.meta.url))

const read = (path) => {
	try {
		return fs.readFileSync(path, 'utf8')
	} catch {
		return '' // The process or thread is gone.
	}
}
/** Peak memory of a process and everything below it, by process. */
const peak = (pid) => {
	const own = /VmHWM:\s+(\d+)/.exec(read(`/proc/${pid}/status`))?.[1]
	const threads = fs.existsSync(`/proc/${pid}/task`) ? fs.readdirSync(`/proc/${pid}/task`) : []
	const children = threads.flatMap((t) => read(`/proc/${pid}/task/${t}/children`).split(' ').filter(Boolean))
	return Object.assign(own ? { [pid]: +own } : {}, ...children.map(peak))
}
/** `watch` adds the peak memory of the process and its children, at the cost of some noise. */
const run = (name, watch) =>
	new Promise((resolve, reject) => {
		const child = spawn(command[0], [...command.slice(1), script, name, edit, ...args], {
			stdio: ['ignore', 'pipe', 'inherit'],
		})
		let out = ''
		const peaks = {}
		const timer = watch && setInterval(() => Object.assign(peaks, peak(child.pid)), 4)
		child.stdout.on('data', (d) => (out += d))
		child.on('close', (code) => {
			clearInterval(timer)
			if (code) return reject(new Error(`${name} failed`))
			resolve({ ...JSON.parse(out), peakMB: Object.values(peaks).reduce((a, b) => a + b, 0) / 1024 })
		})
	})

const samples = Object.fromEntries(cases.map((c) => [c, []]))
for (const c of cases) await run(c, false) // Warm-up, not recorded. It also fills the cache of today-cached.
const load = [loadavg()[0]]
for (let i = 0; i < rounds; i++)
	for (const c of i % 2 ? [...cases].reverse() : cases) samples[c].push(await run(c, false))
load.push(loadavg()[0])
const memory = {}
for (const c of cases) memory[c] = (await run(c, true)).peakMB

const stats = (list) => {
	const v = list.filter((x) => x !== undefined).sort((a, b) => a - b)
	if (!v.length) return undefined
	const mid = v.length >> 1
	return { median: v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2, min: v[0], max: v[v.length - 1], n: v.length }
}
const show = (s) =>
	s
		? `${s.median.toFixed(s.median < 100 ? 1 : 0)} (${s.min.toFixed(s.min < 100 ? 1 : 0)}..${s.max.toFixed(s.max < 100 ? 1 : 0)})`
		: '-'
const table = cases.map((c) => ({
	case: c,
	cold: stats(samples[c].map((s) => s.coldMs)),
	work: stats(samples[c].map((s) => s.workMs)),
	edit: stats(samples[c].map((s) => s.editMs)),
	checked: stats(samples[c].map((s) => s.checkedMs)),
	peakMB: Math.round(memory[c]),
	output: [...new Set(samples[c].map((s) => s.sha))].join(' '),
	editOutput: [...new Set(samples[c].map((s) => s.editSha).filter(Boolean))].join(' '),
}))
console.log(
	`${args.length} entries, ${rounds} rounds, load ${load.map((l) => l.toFixed(1)).join(' to ')}. Milliseconds: median (min..max)`,
)
for (const r of table)
	console.log(
		`${r.case.padEnd(16)} cold ${show(r.cold).padEnd(22)} work ${show(r.work).padEnd(22)} edit ${show(r.edit).padEnd(20)} checked ${show(r.checked).padEnd(20)} peak ${r.peakMB} MB  output ${r.output} ${r.editOutput}`,
	)
if (new Set(table.map((r) => r.output)).size > 1 || new Set(table.map((r) => r.editOutput).filter(Boolean)).size > 1) {
	console.log('OUTPUT DIFFERS')
	process.exitCode = 1
}
if (json) fs.writeFileSync(json, JSON.stringify({ entries: args.length, rounds, load, table, samples }, null, 1))
