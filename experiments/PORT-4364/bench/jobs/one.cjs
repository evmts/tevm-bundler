'use strict'
// One contract, as a bundler plugin asks for it. Prints a digest of the module map plus the time
// to load the binding, the time of the first call, and the threads the binding added.
// Usage: one.cjs <binding> <file.sol>
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')

const [binding, file] = process.argv.slice(2)
const threads = () => Number(/Threads:\s*(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1])
const ms = (from) => Number(process.hrtime.bigint() - from) / 1e6
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)

const main = async () => {
	const code = readFileSync(file, 'utf8')
	const before = threads()
	const start = process.hrtime.bigint()
	const { moduleFactoryJs } = require(binding)
	const loaded = ms(start)
	const called = process.hrtime.bigint()
	const modules = await moduleFactoryJs(file, code, [], [])
	const first = ms(called)
	console.log(
		JSON.stringify({
			modules: Object.keys(modules).length,
			sorted: digest(Object.entries(modules).sort(([a], [b]) => (a < b ? -1 : 1))),
			asReturned: digest(modules),
			loadMs: loaded,
			firstCallMs: first,
			addedThreads: threads() - before,
		}),
	)
}

main()
