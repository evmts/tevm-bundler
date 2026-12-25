import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generate } from './generate.mjs'
import { byFrontEnd, bySolc, fixture } from './helpers.mjs'

/** Compared as text, because key order and element order are part of the module that users import. */
const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b)

for (const [name, source] of Object.entries(fixture)) {
	for (const [ending, text] of [
		['LF', source],
		['CRLF', source.replaceAll('\n', '\r\n')],
	]) {
		test(`${name} (${ending}) gives solc's ABI and userdoc`, () => {
			const files = { [`/p/${name}`]: /** @type {string} */ (text) }
			const { contracts, error } = bySolc(files, `/p/${name}`)
			assert.equal(error, undefined)
			assert.equal(JSON.stringify(byFrontEnd(files, `/p/${name}`), null, 1), JSON.stringify(contracts, null, 1))
		})
	}
}

const seeds = Number(process.env['PORT4376_SEEDS'] ?? 400)
test(`${seeds} generated projects give solc's ABI and userdoc`, (t) => {
	let compared = 0
	for (let seed = 0; seed < seeds; seed++) {
		const files = Object.fromEntries(Object.entries(generate(seed)).map(([name, text]) => [`/p/${name}`, text]))
		const { contracts } = bySolc(files, '/p/Main.sol')
		if (contracts === undefined) continue
		assert.equal(JSON.stringify(byFrontEnd(files, '/p/Main.sol')), JSON.stringify(contracts), `seed ${seed}`)
		compared++
	}
	t.diagnostic(`${compared} identical, ${seeds - compared} not valid Solidity`)
	assert.ok(compared > seeds * 0.98, `only ${compared} generated projects were valid`)
})

// Negative controls: each edit changes what solc reports, so a comparison that still passed would be worthless.
const edits = /** @type {const} */ ([
	['an indexed parameter', 'reach.sol', 'event Noted(address who);', 'event Noted(address indexed who);'],
	['an accessor in place of a private variable', 'reach.sol', 'uint256 internal start', 'uint256 public start'],
	[
		'the overload that a call selects',
		'reach.sol',
		'function set(uint64 v) external { s.put(v); }',
		'function set(uint64 v) external { v; }',
	],
	[
		'an override that hides a revert',
		'reach.sol',
		'function hook() internal override { super.hook(); }',
		'function hook() internal override { }',
	],
	['documentation text', 'natspec.sol', '@notice', '@dev'],
])
for (const [what, name, from, to] of edits) {
	test(`negative control: notices ${what}`, () => {
		const before = /** @type {string} */ (fixture[name])
		assert.ok(before.includes(from))
		const files = (/** @type {string} */ text) => ({ '/p/a.sol': text })
		const changed = before.replace(from, to)
		assert.ok(!same(byFrontEnd(files(before), '/p/a.sol'), bySolc(files(changed), '/p/a.sol').contracts))
		assert.ok(same(byFrontEnd(files(changed), '/p/a.sol'), bySolc(files(changed), '/p/a.sol').contracts))
	})
}

/** Inputs that the front end must hand over instead of guessing. */
const refusals = {
	'a pragma that excludes the bundled solc': 'pragma solidity 0.8.20; contract A {}',
	'a missing pragma': 'contract A {}',
	'an unterminated comment': 'pragma solidity ^0.8.20; contract A {} /* ',
	'an unterminated string': 'pragma solidity ^0.8.20; contract A { string s = "x; }',
	'an unbalanced bracket': 'pragma solidity ^0.8.20; contract A { function f() external { ( } }',
	'a byte order mark': '\ufeffpragma solidity ^0.8.20; contract A {}',
	'an unknown type': 'pragma solidity ^0.8.20; contract A { function f(Nope a) external {} }',
	'a cyclic hierarchy': 'pragma solidity ^0.8.20; contract A is B {} contract B is A {}',
	'an import that does not exist': 'pragma solidity ^0.8.20; import "nope/Nope.sol"; contract A {}',
	'a file without contracts': 'pragma solidity ^0.8.20; struct S { uint a; }',
	'an error that is only reachable if a function pointer is called':
		'pragma solidity ^0.8.20; error E(); function f() pure { revert E(); } contract A { function g(bool a) external pure { function() internal pure p = a ? f : h; p(); } function h() internal pure {} }',
	'an array length that is not constant':
		'pragma solidity ^0.8.20; contract A { uint n; function f(uint[n] memory) external {} }',
}
for (const [what, source] of Object.entries(refusals)) {
	test(`abstains on ${what}`, () => {
		assert.throws(() => byFrontEnd({ '/p/a.sol': source }, '/p/a.sol'), { name: 'Abstain' })
	})
}
