// Checks the WebAssembly scan without the Rust addon, so it runs on FreeBSD too.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'
import { buildCore } from '../build.mjs'
import { loadScanner } from '../scanner.mjs'
import { scan as reference } from './reference.mjs'

let scan
before(() => {
	scan = loadScanner(process.env.PORTABLE_CORE ?? buildCore(mkdtempSync(join(tmpdir(), 'port-4359-scan-'))))
})

/** Returns the literals that both scanners find, or undefined if both refuse. */
const literals = (source) => {
	const bytes = Buffer.from(source)
	const ranges = scan(bytes)
	assert.deepEqual(ranges, reference(bytes.latin1Slice()), JSON.stringify(source))
	return ranges?.flatMap((start, i) => (i % 2 ? [] : [bytes.toString('utf8', start, ranges[i + 1])]))
}

test('finds every import form in source order', () => {
	const source = [
		'pragma solidity ^0.8.0;',
		'import "./A.sol";import\'./B.sol\';',
		'import "./C.sol" as C;',
		'import * as D from "./D.sol";',
		'import {E, F as G} from "./E.sol";',
		'contract H { string s = "import \\"./no.sol\\";"; }',
		'import /* "./no.sol"; */ {from} // "./no.sol";\r\nfrom "./I.sol" /* ; */;',
	].join('\n')
	assert.deepEqual(literals(source), [
		'"./A.sol"',
		"'./B.sol'",
		...['C', 'D', 'E', 'I'].map((name) => `"./${name}.sol"`),
	])
})

test('ignores imports in comments, strings, bodies and longer words', () => {
	for (const source of [
		'// import "./a.sol";',
		'/* import "./a.sol"; **/',
		'contract C { /* } */ string s = \'} import "./a.sol";\'; }',
		'uint constant importer = 1; uint constant import$ = 2;',
		'contract C { function f() public { assembly { let a := "{" } } }',
	])
		assert.deepEqual(literals(source), [], source)
})

test('keeps pragma tokens verbatim', () => {
	// Mutation testing against the Rust addon found both of these.
	assert.deepEqual(literals('pragma s}olidity ^0.8.24; import "./a.sol";'), ['"./a.sol"'])
	assert.deepEqual(literals('pragma x\'y ^0.8.20;\nz\'q; import "./a.sol";'), ['"./a.sol"'])
	assert.deepEqual(literals('pragma import "./no.sol"; import "./a.sol";'), ['"./a.sol"'])
})

test('refuses malformed sources instead of returning a partial list', () => {
	for (const source of [
		...[
			'import "./a.sol"',
			'import "";',
			'import {} from "./a.sol";',
			'import {A,} from "./a.sol";',
			'import A from "./a.sol";',
		],
		...[
			'import * from "./a.sol";',
			'import "./a.sol" "./b.sol";',
			'import hex"2e";',
			'import "./é.sol";',
			'import {1a} from "a";',
		],
		...[
			'import "./a.sol"; }',
			'import "./a.sol"; contract C {',
			'import "./a.sol"; /* x',
			'import "./a.sol"; contract C { string s = "x\n"; }',
		],
		...['\ufeffimport "./a.sol";', '\u00a0import "./a.sol";', 'pragma solidity ^0.8.0', 'import', '"'],
	])
		assert.equal(literals(source), undefined, source)
})

test('finds tokens at every offset of a 16-byte load', () => {
	for (let pad = 0; pad < 40; pad++) {
		const space = ' '.repeat(pad)
		const body = `contract C {${space}string s = "${space}\\"}${space}"; /*${space}*/ //${space}}\n}`
		assert.deepEqual(literals(`${space}${body}${space}import${space}"${'a'.repeat(pad + 1)}"${space};`), [
			`"${'a'.repeat(pad + 1)}"`,
		])
		assert.equal(literals(`import "a";${space}/*${space}*`), undefined)
		assert.equal(literals(`import "a";${space}"${space}\\`), undefined)
	}
})

test('a shorter source never sees bytes of an earlier one', () => {
	assert.deepEqual(literals(`${'import "./long.sol";'.repeat(4000)}`).length, 4000)
	assert.deepEqual(literals('import "./a.sol"; '), ['"./a.sol"'])
	assert.equal(literals('import "./a.sol'), undefined)
	assert.deepEqual(literals(''), [])
})
