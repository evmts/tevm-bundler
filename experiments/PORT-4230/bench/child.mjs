/** One measurement in a fresh process: `node child.mjs <engine> <directory> cold|warm|edit <cacheDir> [workload]`. */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { buildOnce, createConfig, watchApp } from '../lib/watchApp.js'
import { createWorkloads } from './workloads.mjs'

const [, , engine, directory, mode, cacheDir, workloadName] = /** @type {any[]} */ (process.argv)
const real = process.stdout.write.bind(process.stdout)
console.log = console.warn = console.error = () => {}
process.chdir(directory)
await writeFile(join(directory, 'tevm.config.json'), JSON.stringify({ cacheDir }))
const loop = monitorEventLoopDelay({ resolution: 1 })
loop.enable()
/** @type {Record<string, unknown>} */
let result
if (mode === 'edit') {
	const { sharedFile, leafFile, edit } = /** @type {any} */ (createWorkloads(''))[workloadName]
	const watcher = await watchApp(createConfig(directory, engine, './main.js'))
	const first = await watcher.nextBuild(0)
	if (first.hasErrors()) throw new Error(first.toString('errors-only'))
	await watcher.settle()
	result = {}
	for (const [kind, name] of [
		['shared', sharedFile],
		['leaf', leafFile],
	]) {
		const file = join(directory, 'contracts', name)
		const original = await readFile(file, 'utf8')
		const samples = []
		let stall = 0
		for (let i = 0; i < 8; i++) {
			loop.reset()
			const outcome = await watcher.edit(file, edit(original, 100 + i), undefined)
			if (outcome.outcome !== 'updated') throw new Error(`${kind} edit: ${JSON.stringify(outcome)}`)
			// The first edits still warm the JIT up.
			if (i >= 2) {
				samples.push(outcome.ms)
				stall = Math.max(stall, loop.max / 1e6)
			}
			await new Promise((resolve) => setTimeout(resolve, 60))
		}
		await watcher.edit(file, original, undefined)
		result[kind] = { samples, stall }
	}
	await watcher.close()
} else {
	const startedAt = performance.now()
	const config = createConfig(directory, engine, './main.js', { hot: engine === 'live', cache: false })
	const stats = await buildOnce(config)
	const ms = performance.now() - startedAt
	if (stats.hasErrors()) throw new Error(stats.toString('errors-only'))
	result = {
		ms,
		total: performance.now(),
		stall: loop.max / 1e6,
		rss: process.resourceUsage().maxRSS / 1024,
		hash: createHash('sha256')
			.update(await readFile(join(directory, 'dist/main.js')))
			.digest('hex'),
	}
}
// The current plugin writes its cache after the build has finished; exit only when that is done.
process.once('beforeExit', () => {
	real(JSON.stringify(result))
	process.exit(0)
})
