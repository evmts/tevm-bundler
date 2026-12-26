const assert = require('node:assert/strict')
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { moduleFactoryJs, resolveImportsJs } = require('../index.js')

async function main() {
	const fixtures = join(__dirname, 'fixtures')
	const entry = join(fixtures, 'Test.sol')
	const dependency = join(fixtures, 'Dependency.sol')
	const contracts = join(fixtures, 'contracts')
	const external = join(contracts, 'External.sol')
	const remappings = [['@lib/', contracts]]
	const code = await readFile(entry, 'utf8')

	const imports = await resolveImportsJs(entry, code, remappings)
	assert.deepEqual(
		imports.map(({ original, absolute }) => [original, absolute]),
		[
			['./Dependency.sol', dependency],
			['@lib/External.sol', external],
		],
	)

	// Both the entry and the remapped contract import the same dependency.
	const expected = [entry, dependency, external].sort()
	const iterations = 5
	let totalMs = 0
	for (let i = 0; i < iterations; i++) {
		const start = process.hrtime.bigint()
		const graph = await moduleFactoryJs(entry, code, remappings)
		totalMs += Number(process.hrtime.bigint() - start) / 1_000_000

		assert.deepEqual(Object.keys(graph).sort(), expected)
		assert.deepEqual(graph[entry].importedIds, [dependency, external])
		assert.deepEqual(graph[external].importedIds, [dependency])
		assert.deepEqual(graph[dependency].importedIds, [])
	}
	console.log(`Resolved 3 modules in ${iterations} runs. Average: ${(totalMs / iterations).toFixed(2)} ms per graph.`)
}

main().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
