// Runs all designs on small projects that are awkward on Windows and prints what each returns.
// Usage: node cases.mjs <compare binary> <empty directory> [<repo>/packages]
//
// The graphs stay in <directory>/cases-*/case-*/<design>.json, so compile.mjs can hand them to solc.
// With the packages, it also runs the TypeScript resolver that the bundler plugins use today.

import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { platform } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [binary, directory, packages] = process.argv.slice(2)
if (!binary || !directory) {
	console.error('usage: node cases.mjs <compare binary> <directory> [<repo>/packages]')
	process.exit(2)
}
const reference = fileURLToPath(new URL('reference.mjs', import.meta.url))
const deep = 'a-directory-name-of-forty-characters-00/'.repeat(7)
const erc20 = { 'node_modules/@oz/token/ERC20.sol': 'import "../Context.sol";', 'node_modules/@oz/Context.sol': '' }
/** The first file is the entry. */
const cases = {
	'plain relative imports': { 'src/A.sol': 'import "./B.sol";', 'src/B.sol': '' },
	'package file imported directly and by its package': {
		'src/A.sol': 'import "@oz/token/ERC20.sol";\nimport "@oz/Context.sol";',
		...erc20,
	},
	'package file through a remapping and by its package': {
		'src/A.sol': 'import "@oz/token/ERC20.sol";\nimport "oz/Context.sol";',
		...erc20,
	},
	'same file through a remapping and a relative path': {
		'src/A.sol': 'import "@src/B.sol";\nimport "./B.sol";',
		'src/B.sol': '',
	},
	'import with the wrong case': { 'src/A.sol': 'import "./b.sol";', 'src/B.sol': '' },
	'right and wrong case in one graph': {
		'src/A.sol': 'import "./B.sol";\nimport "./C.sol";',
		'src/B.sol': '',
		'src/C.sol': 'import "./b.sol";',
	},
	'backslash separators': { 'src/A.sol': 'import ".\\\\lib\\\\B.sol";', 'src/lib/B.sol': '' },
	'cycle back to the entry': { 'src/A.sol': 'import "./B.sol";', 'src/B.sol': 'import "./A.sol";' },
	'half-typed function body': { 'src/A.sol': 'import "./B.sol";\ncontract A { function f(', 'src/B.sol': '' },
	'one of three imports missing': {
		'src/A.sol': 'import "./B.sol";\nimport "./Gone.sol";\nimport "./C.sol";',
		'src/B.sol': '',
		'src/C.sol': '',
	},
	'trailing dot that only Win32 accepts': { 'src/A.sol': 'import "./B.sol.";', 'src/B.sol': '' },
	'project in "Müller projects"': { 'src/A.sol': 'import "./B.sol";', 'src/B.sol': '' },
	'path longer than 260 characters': { [`${deep}A.sol`]: 'import "./B.sol";', [`${deep}B.sol`]: '' },
	'import that climbs out of its remapping': { 'src/A.sol': 'import "@src/../B.sol";', 'B.sol': '' },
}

const base = mkdtempSync(join(resolve(directory), 'cases-'))
const describe = (design, root, entry) => {
	const graph = join(root, `${design}.json`)
	const maps = ['@src/=src', 'oz/=node_modules/@oz']
	writeFileSync(join(root, 'one.txt'), entry)
	const [command, args] =
		design === 'typescript'
			? [process.execPath, [reference, packages, root, 'graph', '--entries=one.txt', `--graph=${graph}`, ...maps]]
			: [binary, [design, '--root', root, ...maps.flatMap((map) => ['--map', map]), '--graph', graph, entry]]
	const { status, stdout } = spawnSync(command, args, { encoding: 'utf8' })
	if (status !== 0) return 'error, no graph'
	const { errorCount, warningCount } = JSON.parse(stdout)
	const ids = Object.keys(Object.values(JSON.parse(readFileSync(graph, 'utf8')))[0] ?? {})
	const same = (id) => id.replaceAll('\\', '/').replace('//?/', '').toLowerCase()
	const files = new Set(ids.map(same)).size
	const parts = [ids.length === files ? `${files} files` : `${files} files under ${ids.length} ids`]
	if (errorCount) parts.push(ids.length ? `${errorCount} error` : 'error, no graph')
	if (warningCount) parts.push(`${warningCount} warning`)
	return parts.slice(ids.length ? 0 : 1).join(', ')
}
const designs = [...(packages ? ['typescript'] : []), 'today', 'improved', 'listing']
console.log(`${platform()}\n\n| case | ${designs.join(' | ')} |\n| --- |${' --- |'.repeat(designs.length)}`)
for (const [i, [name, files]] of Object.entries(cases).entries()) {
	const root = join(base, name.includes('Müller') ? 'Müller projects' : `case-${i}`)
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true })
		// Each file declares a contract with its own name, so solc rejects a graph that holds a file twice.
		const body = text.includes('contract') ? text : `${text}\ncontract ${basename(path, '.sol')} {}`
		writeFileSync(join(root, path), `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n${body}\n`)
	}
	console.log(`| ${name} | ${designs.map((design) => describe(design, root, Object.keys(files)[0])).join(' | ')} |`)
}
