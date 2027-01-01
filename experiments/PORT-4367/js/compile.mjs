// Compiles the graphs that `compare --graph` wrote with solc, exactly as @tevm/compiler hands them over.
// Usage: node compile.mjs <graph.json>...   (needs solc@0.8.39 resolvable from the working directory)

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const solc = createRequire(join(process.cwd(), 'x.js'))('solc')
for (const file of process.argv.slice(2)) {
	const graphs = Object.entries(JSON.parse(readFileSync(file, 'utf8')))
	const failures = []
	for (const [entry, modules] of graphs) {
		const input = {
			language: 'Solidity',
			sources: Object.fromEntries(Object.entries(modules).map(([id, { code }]) => [id, { content: code }])),
			settings: { outputSelection: { '*': { '*': ['abi'] } } },
		}
		const { errors = [] } = JSON.parse(solc.compile(JSON.stringify(input)))
		const first = errors.find(({ severity }) => severity === 'error')
		if (first) failures.push(`${entry}: ${first.type}: ${first.message}`)
	}
	console.log(JSON.stringify({ file, graphs: graphs.length, compiled: graphs.length - failures.length, failures }))
}
