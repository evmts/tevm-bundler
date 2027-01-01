// Measures one engine in one fresh process and prints one JSON line. Started by run.mjs.
//   node one.cjs <engine module> <first | project> <entry file or directory>
'use strict'
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { performance } = require('node:perf_hooks')

const [, , engine, workload, target] = process.argv
const status = (key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(readFileSync('/proc/self/status', 'utf8'))[1])
const result = {}
const measure = async (name, job) => {
	const cpu = process.cpuUsage()
	const start = performance.now()
	const value = await job()
	result[`${name}Ms`] = performance.now() - start
	const { user, system } = process.cpuUsage(cpu)
	result[`${name}CpuMs`] = (user + system) / 1000
	return value
}
const solidityFiles = (directory) =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		return entry.isDirectory() ? solidityFiles(path) : path.endsWith('.sol') ? [path] : []
	})
const source = (path) => readFileSync(path, 'utf8')

const main = async () => {
	// Everything the harness itself needs is warm before the clock starts.
	const entries = workload === 'first' ? [target] : solidityFiles(target)
	const inputs = entries.map((path) => [path, source(path), [], []])
	const before = { rss: status('VmRSS'), threads: status('Threads') }
	await measure('load', () => {
		result.engine = require(engine)
	})
	const { moduleFactoryJs } = result.engine
	delete result.engine
	if (workload === 'first') {
		const graph = await measure('first', () => moduleFactoryJs(...inputs[0]))
		result.files = Object.keys(graph).length
		result.rssKb = status('VmRSS') - before.rss
		result.threads = status('Threads') - before.threads
		const samples = []
		for (let n = 0; n < 60; n++) {
			const start = performance.now()
			await moduleFactoryJs(...inputs[0])
			samples.push(performance.now() - start)
		}
		result.warmMs = samples.slice(30).sort((a, b) => a - b)[15]
	} else {
		result.entries = inputs.length
		// What `tevm-gen` does with a contracts directory: every entry at once, in a new process.
		const graphs = await measure('project', () => Promise.all(inputs.map((input) => moduleFactoryJs(...input))))
		result.files = graphs.reduce((sum, graph) => sum + Object.keys(graph).length, 0)
	}
	console.log(JSON.stringify(result))
}
main().catch((error) => {
	console.log(JSON.stringify({ error: String(error.message).split('\n')[0].slice(0, 160) }))
})
