'use strict'

// Runs one resolver on one entry and prints what it found. Started by portability.test.cjs,
// on Linux with the APFS emulation preloaded.
const fs = require('node:fs')
const [entry, native] = process.argv.slice(2)
const { ImportGraph } = require('../src/index.cjs')

async function main() {
	if (native)
		return { modules: Object.values(await require(native).moduleFactoryJs(entry, fs.readFileSync(entry, 'utf8'))) }
	const graph = new ImportGraph()
	graph.build(entry)
	return { modules: [...graph.modules.values()], aliases: graph.aliases }
}
main().then(
	(result) => process.stdout.write(JSON.stringify(result)),
	(error) => process.stdout.write(JSON.stringify({ error: error.message })),
)
