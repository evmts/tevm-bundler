/**
 * Usage: OPENZEPPELIN=/path/to/@openzeppelin/contracts node bench/run.mjs [rounds]
 * Without OPENZEPPELIN that workload is skipped. Engines run in rotating order, each in a fresh process.
 * Saving files is measured in the first round only, six times per kind of file.
 */
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createWorkloads, writeWorkload } from './workloads.mjs'

const rounds = Number(process.argv[2] ?? 5)
const child = fileURLToPath(new URL('./child.mjs', import.meta.url))
const engines = ['current', 'improved', 'session', 'live']
let caches = 0

const measure = async (/** @type {string[]} */ ...args) => {
	const { stdout } = await promisify(execFile)(process.execPath, [child, ...args], { maxBuffer: 1 << 28 })
	return JSON.parse(stdout)
}
const summary = (/** @type {number[]} */ values) => {
	const sorted = values.toSorted((a, b) => a - b)
	const at = (/** @type {number} */ q) => /** @type {number} */ (sorted[Math.round((sorted.length - 1) * q)])
	return `${at(0.5).toFixed(0)} (${at(0).toFixed(0)}-${at(1).toFixed(0)})`
}

for (const [name, workload] of Object.entries(createWorkloads(process.env['OPENZEPPELIN'] ?? ''))) {
	if (name === 'openzeppelin' && !process.env['OPENZEPPELIN']) continue
	const directory = await writeWorkload(name, workload)
	/** @type {Record<string, any>} */
	const samples = Object.fromEntries(engines.map((engine) => [engine, { cold: [], warm: [], edits: [] }]))
	for (let round = 0; round < rounds; round++) {
		for (let i = 0; i < engines.length; i++) {
			const engine = /** @type {string} */ (engines[(round + i) % engines.length])
			const cacheDir = `.tevm-${caches++}`
			samples[engine].cold.push(await measure(engine, directory, 'cold', cacheDir))
			if (engine === 'current') samples[engine].warm.push(await measure(engine, directory, 'warm', cacheDir))
			if (round === 0) samples[engine].edits.push(await measure(engine, directory, 'edit', `.tevm-${caches++}`, name))
		}
	}
	const hashes = new Set(
		engines
			.filter((engine) => engine !== 'live')
			.flatMap((engine) => [...samples[engine].cold, ...samples[engine].warm].map(({ hash }) => hash)),
	)
	console.log(`\n## ${workload.title}\n`)
	console.log(
		`Bundles identical across engines and rounds: ${hashes.size === 1 ? 'yes' : `NO (${hashes.size} variants)`}\n`,
	)
	console.log('Median (min-max), ms unless noted\n')
	console.log('| | current | improved | session | live |\n| --- | --- | --- | --- | --- |')
	const row = (/** @type {string} */ title, /** @type {(s: any) => number[]} */ pick) =>
		console.log(
			`| ${title} | ${engines.map((e) => (pick(samples[e]).length ? summary(pick(samples[e])) : '-')).join(' | ')} |`,
		)
	row('cold build', (s) => s.cold.map((/** @type {any} */ r) => r.ms))
	row('cold build, whole process', (s) => s.cold.map((/** @type {any} */ r) => r.total))
	row('restart with a warm .tevm cache', (s) => s.warm.map((/** @type {any} */ r) => r.ms))
	row('longest stall of the bundler thread, cold', (s) => s.cold.map((/** @type {any} */ r) => r.stall))
	row('peak memory, cold (MiB)', (s) => s.cold.map((/** @type {any} */ r) => r.rss))
	row('save a file every contract uses', (s) => s.edits.flatMap((/** @type {any} */ r) => r.shared.samples))
	row('save one contract', (s) => s.edits.flatMap((/** @type {any} */ r) => r.leaf.samples))
	row('longest stall while saving the shared file', (s) => s.edits.map((/** @type {any} */ r) => r.shared.stall))
}
