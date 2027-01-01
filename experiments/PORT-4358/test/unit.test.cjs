'use strict'

// Behaviour that can be checked without the native addon.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { createResolver, moduleFactoryJs, processModule, resolveImports } = require('../src/index.cjs')
const { rewriteImports, scanImports } = require('../src/scan.cjs')

const project = (files) => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-')))
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
		fs.writeFileSync(path.join(root, name), text)
	}
	return root
}

const names = (root, graph) => Object.keys(graph).map((file) => path.relative(root, file))

test('text that only looks like an import is ignored', () => {
	const code = `// import "a";
/* import "b"; */ contract C { string s = "import 'c';"; uint important; }
import "./real.sol"; // import "d";`
	assert.deepEqual(
		scanImports(code).map(({ path: found }) => found),
		['./real.sol'],
	)
})

test('rewriting changes only the literal and keeps its quote style', () => {
	const code = `import {A} from './a.sol'; // it's "fine"\ncontract C {}`
	const rewritten = rewriteImports(code, scanImports(code), ["/x/it's é.sol"])
	assert.equal(rewritten, `import {A} from '/x/it\\'s \\xc3\\xa9.sol'; // it's "fine"\ncontract C {}`)
	// Reading the result back gives the same path.
	assert.equal(scanImports(rewritten)[0].path, "/x/it's é.sol")
})

test('an import error names its position and cause', async () => {
	await assert.rejects(
		resolveImports('/x/A.sol', 'pragma solidity ^0.8.0;\nimport "./a.sol"\ncontract A {}'),
		(error) => {
			assert.equal(error.code, 'GenericFailure')
			assert.match(error.message, /Expected ; after import at offset 41/)
			return true
		},
	)
})

test('every unresolved import of a file is reported at once', async () => {
	const root = project({})
	const call = moduleFactoryJs(`${root}/A.sol`, 'import "nope/x.sol"; import "nope/y.sol";')
	await assert.rejects(call, (error) => error.errors.length === 2)
})

test('graph keys are breadth first and do not vary between calls', async () => {
	const root = project({ 'b.sol': 'import "./c.sol";', 'c.sol': 'import "./A.sol";', 'd.sol': '' })
	const code = 'import "./b.sol"; import "./d.sol";'
	for (let i = 0; i < 20; i++) {
		const graph = await moduleFactoryJs(`${root}/A.sol`, code)
		assert.deepEqual(names(root, graph), ['A.sol', 'b.sol', 'd.sol', 'c.sol'])
	}
})

test('the README forms work: a remapping record, resolveImports and processModule', async () => {
	const root = project({ 'oz/token/IERC20.sol': 'interface IERC20 {}', 'Dep.sol': 'contract Dep {}' })
	const code = 'import "./Dep.sol"; import "@openzeppelin/token/IERC20.sol";'
	const remappings = { '@openzeppelin/': `${root}/oz/` }
	const expected = [`${root}/Dep.sol`, `${root}/oz/token/IERC20.sol`]
	const imports = await resolveImports(`${root}/A.sol`, code, remappings, [])
	assert.deepEqual(
		imports.map(({ absolute }) => absolute),
		expected,
	)
	const module = await processModule(`${root}/A.sol`, code, remappings, [])
	assert.deepEqual(module.imported_ids, expected)
	assert.equal(module.code, `import "${expected[0]}"; import "${expected[1]}";`)
})

test('files that are not UTF-8 are rejected, and U+FFFD itself is not', async () => {
	const root = project({ 'ok.sol': '// \ufffd', 'bad.sol': Buffer.from([0x2f, 0x2f, 0xff]) })
	await moduleFactoryJs(`${root}/A.sol`, 'import "./ok.sol";')
	await assert.rejects(moduleFactoryJs(`${root}/A.sol`, 'import "./bad.sol";'), /not valid UTF-8/)
})

test('a long walk yields to the event loop', async () => {
	const files = {}
	for (let i = 0; i < 3000; i++) files[`${i}.sol`] = i < 2999 ? `import "./${i + 1}.sol";` : ''
	const root = project(files)
	let ticks = 0
	let running = true
	const tick = () => {
		ticks++
		if (running) setImmediate(tick)
	}
	setImmediate(tick)
	const graph = await moduleFactoryJs(`${root}/A.sol`, 'import "./0.sol";')
	running = false
	assert.equal(Object.keys(graph).length, 3001)
	assert.ok(ticks > 1, `the event loop ran ${ticks} times`)
})

test('a package that appears closer to the importer is picked up', () => {
	const root = project({ 'node_modules/p/X.sol': 'contract Far {}', 'src/keep.sol': '' })
	const resolver = createResolver()
	const read = () => Object.keys(resolver.moduleFactorySync(`${root}/src/A.sol`, 'import "p/X.sol";'))[1]
	assert.equal(read(), `${root}/node_modules/p/X.sol`)
	fs.mkdirSync(`${root}/src/node_modules/p`, { recursive: true })
	fs.writeFileSync(`${root}/src/node_modules/p/X.sol`, 'contract Near {}')
	assert.equal(read(), `${root}/src/node_modules/p/X.sol`)
})

test('unsaved editor buffers replace the file on disk', () => {
	const root = project({ 'b.sol': 'contract Saved {}', 'c.sol': '' })
	const buffers = new Map([[`${root}/b.sol`, 'import "./c.sol"; contract Unsaved {}']])
	const resolver = createResolver({ overlay: (file) => buffers.get(file) })
	const read = () => resolver.moduleFactorySync(`${root}/A.sol`, 'import "./b.sol";')
	assert.deepEqual(names(root, read()), ['A.sol', 'b.sol', 'c.sol'])
	buffers.clear()
	assert.equal(read()[`${root}/b.sol`].rawCode, 'contract Saved {}')
	assert.deepEqual(names(root, read()), ['A.sol', 'b.sol'])
})

test('a virtual filesystem can stand in for the disk', async () => {
	const files = new Map([
		['/virtual/b.sol', 'import "./c.sol";'],
		['/virtual/c.sol', 'contract C {}'],
	])
	const readFileSync = (file) => {
		if (!files.has(file)) throw new Error(`no such file ${file}`)
		return files.get(file)
	}
	const resolver = createResolver({ fs: { readFileSync } })
	const graph = await resolver.moduleFactory('/virtual/A.sol', 'import "./b.sol";')
	assert.deepEqual(Object.keys(graph), ['/virtual/A.sol', '/virtual/b.sol', '/virtual/c.sol'])
	files.delete('/virtual/c.sol')
	await assert.rejects(resolver.moduleFactory('/virtual/A.sol', 'import "./b.sol";'), /Could not read \/virtual\/c.sol/)
})
