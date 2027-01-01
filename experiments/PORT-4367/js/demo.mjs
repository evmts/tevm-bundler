// Shows the candidate on a throwaway project. Usage: node demo.mjs <solgraph_node addon>

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

const { Project } = createRequire(import.meta.url)(resolve(process.argv[2]))
const root = mkdtempSync(join(tmpdir(), 'solgraph-'))
const write = (path, text) => {
	mkdirSync(dirname(join(root, path)), { recursive: true })
	writeFileSync(join(root, path), text)
}
const show = (title, project) => {
	const start = performance.now()
	const graph = project.graph('src/Token.sol')
	const took = (performance.now() - start).toFixed(2)
	console.log(`\n${title} (${took} ms)`)
	for (const id of Object.keys(graph.modules).sort()) console.log(`  ${id.slice(id.lastIndexOf('/solgraph-'))}`)
	for (const text of [...graph.errors, ...graph.warnings])
		console.log(`  ! ${text.slice(text.lastIndexOf('/solgraph-'))}`)
	console.log(`  cache written: ${project.save()}`)
}
write('src/Token.sol', 'import "@acme/token/ERC20.sol";\nimport "./Fees.sol";\n')
write('src/Fees.sol', 'library Fees {}\n')
write('node_modules/@acme/token/ERC20.sol', 'import "./IERC20.sol";\n')
write('node_modules/@acme/token/IERC20.sol', 'interface IERC20 {}\n')
// Content read within two seconds of a write is checked again later. Let the files settle.
await setTimeout(2100)
const open = () => new Project(root, { cacheFile: join(root, '.tevm/graph') })
show('First run: reads every file', open())
show('New process: opens no source file', open())
write('src/Fees.sol', 'import "./fees/table.sol";\nlibrary Fees {}\n')
write('src/fees/Table.sol', 'library Table {}\n')
const project = open()
show('A wrong-case import: works on Windows with a warning, fails on Linux with the same advice', project)
console.log(`\nThe project stays in ${root}`)
