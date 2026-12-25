'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { decodeLiteral, rewriteImports, scanImports } = require('../src/scan.cjs')
const { randomFrom } = require('./support.cjs')

const paths = (code) => scanImports(code).map(({ start, end }) => code.slice(start, end))

test('finds the path in every import form', () => {
	const code = `import "a"; import 'b' as B; import * as C from "c"; import {D, E as F} from "d";import"e";
import /* "no" */ {G} // "no"
	from "g";`
	assert.deepEqual(paths(code), ['a', 'b', 'c', 'd', 'e', 'g'])
})

test('ignores import text that is not a statement', () => {
	for (const code of [
		'// import "a";',
		'/* import "a"; */',
		'string s = "import \'a\';";',
		'string s = "\\"; import \'a\';";',
		'uint reimport = 1; uint imports; uint $import; uint import_; "a";',
		'import',
		'import ;',
		'',
	]) {
		assert.deepEqual(paths(code), [], code)
	}
})

test('an unfinished edit does not hide the other imports', () => {
	assert.deepEqual(paths('import "a"\nimport "b";'), ['a', 'b'])
	assert.deepEqual(paths('import "a;\nimport "b";'), ['a;', 'b'])
	assert.deepEqual(paths('import "a"; contract C { function'), ['a'])
})

test('finds an import below a contract', () => {
	assert.deepEqual(paths('contract C { string s = "x"; } import "late"; // important'), ['late'])
})

test('decodes and encodes literals', () => {
	assert.equal(decodeLiteral('a\\x62\\u0063\\\\\\"d'), 'abc\\"d')
	assert.equal(decodeLiteral('caf\\xc3\\xa9 caf\\u00e9'), 'café café')
	assert.equal(decodeLiteral('a\\\nb\\\r\nc'), 'abc')
	for (const bad of ['\\q', '\\x4', '\\xff', '\\']) assert.throws(() => decodeLiteral(bad), undefined, bad)

	for (const path of [`/é "q" 'a' \\b/${String.fromCodePoint(0x1f600)}.sol`, '/é.sol', '/"/a.sol', '/plain/a.sol']) {
		for (const quote of ['"', "'"]) {
			const code = `import ${quote}x${quote};`
			const rewritten = rewriteImports(code, scanImports(code), [path])
			assert.match(rewritten, /^[\x20-\x7e]*$/)
			assert.deepEqual(paths(rewritten).map(decodeLiteral), [path])
		}
	}
})

/** A second opinion: one expression per token, always over the whole source. */
function slowScan(code) {
	const token =
		/\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\\r\n|\\[\s\S]|[^"\\\r\n])*(?:"|\\$|(?=[\r\n])|$)|'(?:\\\r\n|\\[\s\S]|[^'\\\r\n])*(?:'|\\$|(?=[\r\n])|$)|[\w$]+|[\s\S]/g
	const found = []
	let waiting = false
	for (const [text] of code.matchAll(token)) {
		if (/^["']/.test(text)) {
			const closed = text.length > 1 && /^(["'])(?:\\[\s\S]|(?!\1)[^\\])*\1$/.test(text)
			if (waiting) found.push(text.slice(1, closed ? -1 : undefined))
			waiting = false
		} else if (text === ';') waiting = false
		else if (text === 'import') waiting = true
	}
	return found
}

test('agrees with a scanner that reads everything, on random text', () => {
	const random = randomFrom(4357)
	const pieces = [
		'import',
		' ',
		' ',
		';',
		'"',
		"'",
		'\\',
		'/',
		'*',
		'//',
		'/*',
		'*/',
		'\n',
		'\r\n',
		'a',
		'x.sol',
		'"p.sol"',
		"'q.sol'",
		'{A}',
		'from',
		'$',
		'é',
		'import "r.sol";',
	]
	let imports = 0
	for (let i = 0; i < 40_000; i++) {
		const code = Array.from({ length: random.below(24) }, () => random.pick(pieces)).join('')
		const expected = slowScan(code)
		imports += expected.length
		assert.deepEqual(paths(code), expected, JSON.stringify(code))
	}
	assert.ok(imports > 10_000, `the random text held only ${imports} imports`)
})
