/**
 * Agreement with production and with the compiler, on real packages.
 *
 *   SOLGRAPH_CORPUS=<dir with node_modules> node --test test/parity.test.mjs
 *
 * For every contract, the closure must equal what HEAD's TypeScript resolver and the Rust crate compute,
 * and the imports found in a file must equal the ImportDirective nodes of solc's own syntax tree.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { available, loadCrate, loadHead } from '../bench/head.mjs'
import { openGraph } from '../src/index.mjs'
import { scanImports } from '../src/reference.mjs'
import { PRAGMA, tempDir, write } from './project.mjs'

const corpus = process.env['SOLGRAPH_CORPUS']
const root = corpus ? path.resolve(corpus) : ''
// biome-ignore format: a table
const PACKAGES = ['@openzeppelin/contracts', '@openzeppelin/contracts-upgradeable', '@uniswap/v4-core/src', '@uniswap/v4-periphery/src', 'solady/src', '@chainlink/contracts/src']
const entries = PACKAGES.map((name) => `node_modules/${name}`).filter((name) => existsSync(path.join(root, name)))
const skip = !available
	? 'build the workspace or set TEVM_PACKAGES'
	: entries.length === 0
		? 'set SOLGRAPH_CORPUS'
		: false
const { crate, error } = loadCrate()
const sha256 = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex')

/** @param {any} solc @param {string | Buffer} source @returns {string[] | undefined} */
const solcImports = (solc, source) => {
	const settings = { stopAfter: 'parsing', outputSelection: { '*': { '': ['ast'] } } }
	// Parse files written for other compiler versions as well.
	const content = source.toString().replace(/pragma\s+solidity[^;]*;/g, 'pragma solidity >=0.0.0;')
	const input = { language: 'Solidity', sources: { x: { content } }, settings }
	const { ast } = JSON.parse(solc.compile(JSON.stringify(input))).sources?.['x'] ?? {}
	const nodes = /** @type {any[] | undefined} */ (ast?.nodes)
	return nodes?.filter((node) => node.nodeType === 'ImportDirective').map((node) => node.file)
}

test('closures equal those of @tevm/resolutions', { skip }, async (t) => {
	const { moduleFactory, runSync } = await loadHead()
	const fao = { existsSync, readFileSync, readFile: async () => '', exists: async () => false }
	for (const engine of /** @type {const} */ (['native', 'js'])) {
		const snapshot = openGraph({ root, entries, engine }).refresh()
		const count = { equal: 0, broken: 0 }
		for (const entry of snapshot.entries) {
			let modules
			try {
				modules = runSync(moduleFactory(entry, readFileSync(entry, 'utf8'), {}, [], fao, true))
			} catch (e) {
				// HEAD also rejects files whose pragma it cannot parse. That is not a property of the graph.
				if (String(e).includes('pragma')) continue
				assert.equal(snapshot.digest(entry), undefined, `HEAD fails on ${entry}: ${e}`)
				count.broken++
				continue
			}
			assert.ok(snapshot.digest(entry), entry)
			assert.deepEqual(snapshot.closure(entry), [...modules.keys()].sort(), entry)
			for (const { id, rawCode, importedIds } of modules.values()) {
				assert.equal(snapshot.content(id), sha256(rawCode))
				assert.deepEqual(snapshot.imports(id), importedIds)
			}
			count.equal++
		}
		t.diagnostic(
			`${engine}: ${count.equal} closures equal, ${count.broken} broken on both sides, ${snapshot.stats.files} files`,
		)
		assert.ok(count.equal > 100)
	}
})

test('closures equal those of @tevm/resolutions-rs', { skip: skip || (crate ? false : String(error)) }, async (t) => {
	const snapshot = openGraph({ root, entries, semantics: 'resolutions-rs' }).refresh()
	const count = { equal: 0, broken: 0 }
	for (const entry of snapshot.entries) {
		let modules
		try {
			modules = await crate.moduleFactoryJs(entry, readFileSync(entry, 'utf8'))
		} catch (e) {
			assert.equal(snapshot.digest(entry), undefined, `the crate fails on ${entry}: ${e}`)
			count.broken++
			continue
		}
		assert.ok(snapshot.digest(entry), entry)
		assert.deepEqual(snapshot.closure(entry), Object.keys(modules).sort(), entry)
		for (const { id, importedIds } of Object.values(modules)) assert.deepEqual(snapshot.imports(id), importedIds)
		count.equal++
	}
	t.diagnostic(`${count.equal} closures equal, ${count.broken} broken on both sides`)
	assert.ok(count.equal > 100)
})

test('imports equal the ImportDirective nodes of solc', { skip }, async (t) => {
	const { solc } = await loadHead()
	const { data, stats } = openGraph({ root, entries }).refresh()
	let imports = 0
	let rejected = 0
	for (let i = 0; i < stats.files; i++) {
		const file = data.path(i)
		if (!statSync(file, { throwIfNoEntry: false })) continue
		const source = readFileSync(file)
		const expected = solcImports(solc, source)
		if (!expected) {
			rejected++
			continue
		}
		assert.deepEqual(
			scanImports(source).map((item) => item.spec),
			expected,
			file,
		)
		imports += expected.length
	}
	t.diagnostic(`${stats.files} files, ${imports} imports, ${rejected} files that this solc cannot parse`)
})

/** Sources on which a scanner and a compiler are most likely to disagree. */
const TRICKY = {
	'comment and string decoys':
		'// import "./no.sol";\n/* import "./no.sol"; */ import "./B.sol";\nstring constant S = "import \\"./no.sol\\";";\n',
	'every import form':
		'import "./B.sol"; import "./C.sol" as C; import * as D from "./D.sol"; import {A as Z, B} from \'./E.sol\';\n',
	'comments inside the statement': 'import /* "no" */ {A /* ; */ as B} // "no"\n from /**/ "./B.sol" /* x */ ;\n',
	'Yul identifier named import':
		'contract K { function f() external pure returns (string memory s) { assembly { let import := 1 } s = "ghost.sol"; } }\nimport "./B.sol";\n',
	'import after contracts': 'contract K { string s = "}"; }\nlibrary L { /* } */ }\nimport "./B.sol";\n',
	'escapes and continuations': 'import "./\\x42.s\\u006fl"; import "./C\\\n.sol";\n',
	'names that only start or end like the keyword':
		'uint constant importer = 1; uint constant $import = 2; uint constant _import = 3; import "./B.sol";\n',
	'no whitespace': 'import"./B.sol";import{A}from"./C.sol";import*as D from"./D.sol";\n',
	'CRLF and tabs': 'import\r\n\t"./B.sol"\r\n;\r\n',
	'unicode and hex literals':
		'contract K { string s = unicode"☃ import \\"x\\";"; bytes b = hex"00"; }\nimport "./B.sol";\n',
	'comment that looks nested': '/* /* */ import "./B.sol"; // */\n',
	'slashes in strings': 'contract K { string s = "//"; string t = \'/*\'; }\nimport "./B.sol";\n',
}

test('tricky sources: solc, this scanner, and the production scanners', {
	skip: available ? false : skip,
}, async (t) => {
	const { solc, moduleFactory, runSync } = await loadHead()
	const stubs = Object.fromEntries('BCDE'.split('').map((name) => [`${name}.sol`, `${PRAGMA}contract ${name} {}\n`]))
	/** @type {Record<string, string[]>} */
	const wrong = { js: [], crate: [] }
	for (const [name, body] of Object.entries(TRICKY)) {
		const dir = write(tempDir(), { ...stubs, 'A.sol': PRAGMA + body })
		const entry = `${dir}/A.sol`
		const code = PRAGMA + body
		const expected = solcImports(solc, code)
		assert.ok(expected, `solc must accept "${name}"`)
		assert.deepEqual(
			scanImports(Buffer.from(code)).map((item) => item.spec),
			expected,
			name,
		)
		const targets = expected.map((spec) => path.join(dir, spec))
		for (const semantics of /** @type {const} */ (['resolutions', 'resolutions-rs'])) {
			assert.deepEqual(
				openGraph({ root: dir, entries: ['A.sol'], semantics })
					.refresh()
					.imports(entry),
				targets,
				name,
			)
		}
		const check = (/** @type {string} */ who, /** @type {string[] | undefined} */ ids) => {
			if (JSON.stringify(ids) !== JSON.stringify(targets)) wrong[who]?.push(name)
		}
		try {
			const fao = { existsSync, readFileSync, readFile: async () => '', exists: async () => false }
			check('js', runSync(moduleFactory(entry, code, {}, [], fao, true)).get(entry).importedIds)
		} catch {
			check('js', undefined)
		}
		if (crate) check('crate', (await crate.moduleFactoryJs(entry, code).catch(() => ({})))[entry]?.importedIds)
	}
	t.diagnostic(
		`${Object.keys(TRICKY).length} sources. Wrong in @tevm/resolutions: ${wrong['js']?.join(', ') || 'none'}`,
	)
	t.diagnostic(`Wrong in @tevm/resolutions-rs: ${crate ? wrong['crate']?.join(', ') || 'none' : `not run (${error})`}`)
})
