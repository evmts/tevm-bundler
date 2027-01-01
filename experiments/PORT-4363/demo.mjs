#!/usr/bin/env node
/**
 * node demo.mjs [project directory] [entry file or directory ...]
 *
 * Shows the graph of a project: broken imports with their location, digests, and what a second look costs.
 * Without arguments it writes a small project with a cycle, a remapping, and three broken imports.
 */
import path from 'node:path'
import { openGraph } from './src/index.mjs'
import { PRAGMA, tempDir, write } from './test/project.mjs'

const [given, ...entries] = process.argv.slice(2)
const sample = () =>
	write(tempDir('solgraph-demo-'), {
		'contracts/Vault.sol': `${PRAGMA}import "./Bank.sol";\nimport "@kit/Math.sol";\ncontract Vault {}\n`,
		'contracts/Bank.sol': `${PRAGMA}import "./Vault.sol";\ncontract Bank {}\n`,
		'contracts/Broken.sol': `${PRAGMA}import "./Bnak.sol";\nimport {Math} from "@kit/Maths.sol";\nimport "not-installed/Token.sol";\n`,
		'lib/kit/src/Math.sol': `${PRAGMA}library Math {}\n`,
	})
const root = path.resolve(given ?? sample())
const graph = openGraph({
	root,
	...(entries.length > 0 ? { entries } : {}),
	...(given ? {} : { remappings: { '@kit/': `${root}/lib/kit/src/` } }),
})
const timed = () => {
	const start = performance.now()
	const update = graph.update()
	return { ...update, ms: (performance.now() - start).toFixed(2) }
}

const first = timed()
const { snapshot } = first
console.log(`engine      ${first.engine}${graph.fallback ? ` (${graph.fallback})` : ''}`)
console.log(`graph       ${snapshot.entries.length} entries, ${snapshot.stats.files} files, ${first.ms} ms`)
const again = timed()
console.log(`second look ${again.affected.length} affected entries, ${again.ms} ms`)
for (const entry of snapshot.entries.slice(0, 10)) {
	const digest = snapshot.digest(entry)
	const state = digest ? `${digest.slice(0, 16)}  ${snapshot.closure(entry).length} files` : 'incomplete, never cached'
	console.log(`  ${path.relative(root, entry).padEnd(32)} ${state}`)
}
console.log(`problems    ${snapshot.problems.length}`)
for (const problem of snapshot.problems.slice(0, 20)) console.log(`  ${problem.message}`)
