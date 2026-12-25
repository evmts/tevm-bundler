import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createImpact, createToday } from './bundle.mjs'
import { analyze, createImpactGraph } from './engine.mjs'
import { fuzzDense } from './fuzz.mjs'
import { judge, tricky, truth } from './oracle.mjs'

const pragma = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n'
/** @param {Record<string, string>} disk @param {{ remappings?: Record<string, string>, libs?: string[] }} [options] */
const over = (disk, options) => createImpactGraph({ files: { read: (file) => disk[file] }, ...options })
const verdict = (/** @type {ReturnType<typeof over>} */ graph, /** @type {string[]} */ files, entry = '/e.sol') =>
	graph.update(files).get(entry)?.verdict

test('solc agrees with each tricky pair and no verdict is stale', () => {
	for (const pair of tricky) {
		const { errors, differs, verdict } = judge(createImpactGraph, pair)
		assert.deepEqual(errors, [], pair.name)
		assert.equal(differs, pair.leaks, pair.name)
		if (differs) assert.equal(verdict, 'changed', pair.name)
	}
})

test('random edits of name-dense projects are never stale', () => {
	const { stale, compiled, skipped, errors } = fuzzDense(200, 42)
	assert.equal(errors.size, 0)
	assert.equal(compiled, 400)
	assert.ok(skipped > 100)
	assert.deepEqual(stale, [])
})

test('imports survive comments, strings, escapes and a half-typed body', () => {
	const code = `import /* "./no.sol" */ {A} from "./a.sol"; // import "./no.sol";
string constant s = "import './no.sol';";
import "./\\x62.sol" as B; import * as C from './c.sol';
contract X { function f() public { if (`
	const { imports, broken } = analyze(code)
	assert.deepEqual(
		imports.map(({ specifier, line }) => [specifier, line]),
		[
			['./a.sol', 1],
			['./b.sol', 3],
			['./c.sol', 3],
		],
	)
	assert.equal(broken, true)
	assert.equal(analyze('contract A { string s = "unterminated; }').broken, true)
	assert.equal(analyze('/* open').broken, true)
	assert.equal(analyze('').broken, false)
	// solc ends a line comment at U+2028 and then rejects the character.
	const separator = '// note\u2028contract A {}'
	assert.equal(truth({ '/a.sol': separator }, ['/a.sol']).errors.length, 1)
	assert.equal(analyze(separator).broken, true)
})

test('a typo is unknown, and undoing it does not cause a rebuild', () => {
	const disk = { '/e.sol': 'import "./a.sol"; contract E is A {}', '/a.sol': 'contract A { function f() public {} }' }
	const graph = over(disk)
	graph.track('/e.sol')
	const good = disk['/a.sol']
	disk['/a.sol'] = 'contract A { function f() public { }'
	const broken = graph.update(['/a.sol']).get('/e.sol')
	assert.equal(broken?.verdict, 'unknown')
	assert.deepEqual(broken?.why, ['/e.sol:1 -> /a.sol: source does not parse'])
	disk['/a.sol'] = good
	assert.equal(verdict(graph, ['/a.sol']), 'same')
	disk['/a.sol'] = good.replace('f()', 'f(uint8)')
	assert.equal(verdict(graph, ['/a.sol']), 'changed')
})

test('a missing import names the chain and recovers when the file appears', () => {
	/** @type {Record<string, string>} */
	const disk = { '/e.sol': '\nimport "./a.sol"; contract E {}', '/a.sol': 'import "pkg/b.sol";' }
	const graph = over(disk, { libs: ['/lib'] })
	assert.deepEqual(graph.track('/e.sol').problems, ['/e.sol:2 -> /a.sol:1: import "pkg/b.sol" file not found'])
	disk['/lib/pkg/b.sol'] = 'contract B {}'
	assert.equal(verdict(graph, ['/lib/pkg/b.sol']), 'changed')
	delete disk['/lib/pkg/b.sol']
	assert.equal(verdict(graph, ['/lib/pkg/b.sol']), 'unknown')
})

test('remappings use the longest prefix and cannot leave their target', () => {
	const disk = {
		'/e.sol': 'import "@x/y/a.sol"; contract E {}',
		'/two/a.sol': '',
		'/one/y/a.sol': '',
		'/secret.sol': '',
	}
	const graph = over(disk, { remappings: { '@x/': '/one/', '@x/y/': '/two/' } })
	assert.deepEqual(graph.track('/e.sol').files, ['/e.sol', '/two/a.sol'])
	disk['/e.sol'] = 'import "@x/../secret.sol"; contract E {}'
	assert.match(graph.update(['/e.sol']).get('/e.sol')?.why[0] ?? '', /escapes the target/)
})

test('cycles, self-imports and a chain of 20000 files terminate', () => {
	const cycle = over({
		'/e.sol': 'import "./e.sol"; import "./a.sol"; contract E {}',
		'/a.sol': 'import "./e.sol"; contract A {}',
	})
	assert.deepEqual(cycle.track('/e.sol').files, ['/e.sol', '/a.sol'])
	/** @type {Record<string, string>} */
	const disk = {}
	for (let i = 0; i < 20000; i++) disk[`/${i}.sol`] = `import "./${i + 1}.sol"; contract C${i} is C${i + 1} {}`
	disk['/20000.sol'] = 'contract C20000 {}'
	const chain = over(disk)
	assert.equal(chain.track('/0.sol').files.length, 20001)
	disk['/20000.sol'] = 'contract C20000 { uint8 public last; }'
	assert.equal(verdict(chain, ['/20000.sol'], '/0.sol'), 'changed')
})

test('a new file that shadows a library is picked up; the current cache serves the old module', async () => {
	const cwd = fs.mkdtempSync(path.join(process.env.TEST_DIR ?? os.tmpdir(), 'impact-'))
	const write = (/** @type {string} */ file, /** @type {string} */ code) => {
		fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
		fs.writeFileSync(path.join(cwd, file), pragma + code)
	}
	const entry = path.join(cwd, 'app/E.sol')
	write('app/E.sol', 'import {P} from "pkg/P.sol"; contract E is P {}')
	write('lib/pkg/P.sol', 'contract P { function fromLib() external {} }')
	const project = { cwd, entries: [entry], remappings: {}, libs: [path.join(cwd, 'lib')] }
	const today = createToday(project, '.tevm')
	const store = path.join(cwd, 'impact.json')
	const impact = createImpact(project, store)
	assert.equal((await today()).get(entry), (await impact.run(undefined)).get(entry))
	write('node_modules/pkg/P.sol', 'contract P { function fromPackage() external {} }')
	const fresh = (await createToday(project, '.fresh')()).get(entry) ?? ''
	assert.match(fresh, /fromPackage/)
	assert.equal((await impact.run([path.join(cwd, 'node_modules/pkg/P.sol')])).get(entry), fresh)
	assert.equal((await createImpact(project, store).run(undefined)).get(entry), fresh)
	assert.match((await today()).get(entry) ?? '', /fromLib/)
})

test('a type error in a body keeps the module and is reported by the check', async () => {
	const cwd = fs.mkdtempSync(path.join(process.env.TEST_DIR ?? os.tmpdir(), 'impact-'))
	const entry = path.join(cwd, 'E.sol')
	fs.writeFileSync(entry, `${pragma}contract E { function f() public pure returns (uint8) { return 1; } }`)
	const impact = createImpact({ cwd, entries: [entry], remappings: {}, libs: [] })
	const before = (await impact.run(undefined)).get(entry)
	assert.deepEqual(impact.check(), [])
	fs.writeFileSync(entry, fs.readFileSync(entry, 'utf8').replace('return 1', 'return "one"'))
	assert.equal((await impact.run([entry])).get(entry), before)
	assert.match(impact.check()[0], /TypeError/)
})
