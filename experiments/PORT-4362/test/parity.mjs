#!/usr/bin/env node
// Resolves every .sol file below the given directories with two engines and compares the answers.
//
//   node parity.mjs <reference engine> <directory>... [--edges-only]
//
// The reference is any module with `moduleFactoryJs`, such as today's `.node` file. Exits with 1
// when the engines give different answers or when only the reference has an answer.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const edgesOnly = process.argv.includes('--edges-only')
const [reference, ...roots] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'))
const today = require(resolve(reference))
const single = require('../package/index.js')

const files = []
const collect = (directory) => {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) collect(path)
		else if (entry.name.endsWith('.sol')) files.push(path)
	}
}
roots.map((root) => resolve(root)).forEach(collect)

// Today's keys come out of a randomly seeded hash map, so the order is not compared.
const canonical = (graph) =>
	JSON.stringify(
		Object.values(graph)
			.map(({ id, code, rawCode, importedIds }) =>
				edgesOnly ? [id, rawCode, importedIds] : [id, code, rawCode, importedIds],
			)
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	)
const ask = async (engine, ...args) => {
	try {
		return { answer: canonical(await engine.moduleFactoryJs(...args)) }
	} catch (error) {
		return { error: error.message }
	}
}

const total = { files: files.length, same: 0, bothRefuse: 0, different: 0, onlyReference: 0, onlySingle: 0 }
const onlySingle = {}
for (const file of files) {
	const code = readFileSync(file, 'utf8')
	const [left, right] = [await ask(today, file, code, [], []), await ask(single, file, code, [], [])]
	if (left.answer && right.answer) total[left.answer === right.answer ? 'same' : 'different']++
	else if (left.answer) total.onlyReference++
	else if (right.answer) {
		total.onlySingle++
		const cause = /(\w+Error) \{ context_path: "([^"]+)"/.exec(left.error)
		const key = cause ? `${cause[1]} in ${basename(cause[2])}` : left.error.split('\n')[0]
		onlySingle[key] = (onlySingle[key] ?? 0) + 1
	} else total.bothRefuse++
	if ((left.answer && left.answer !== right.answer) || total.different + total.onlyReference > 20)
		console.log('DIFFERENT', file, right.error ?? '')
}
console.log(JSON.stringify({ engine: single.engine.kind, ...total, causes: onlySingle }, null, '\t'))
process.exitCode = total.different + total.onlyReference > 0 ? 1 : 0
