/**
 * Windows rules that do not need Windows: path flavour, drive letters, separators, line endings and module ids. The file
 * tree lives in memory and `path.win32` does the arithmetic. This does not replace a run on a Windows machine.
 */
import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { test } from 'node:test'
import { createEngine } from '../src/engine.mjs'
import { byFrontEnd, bySolc } from './helpers.mjs'

const crlf = (/** @type {string} */ s) => s.replaceAll('\n', '\r\n')
const tree = {
	'C:/Users/A B/app/src/Vault.sol': crlf(`pragma solidity ^0.8.20;
import {Base} from "./base/Base.sol";
import {Token} from "@scope/token/Token.sol";
import {Maths} from "@maths/Maths.sol";
import {Shared} from "shared/Shared.sol";
/// @notice First line
/// second line
contract Vault is Base, Shared {
	Token public token;
	function put(uint256 a) external { Maths.check(a); }
}
`),
	'C:/Users/A B/app/src/base/Base.sol': crlf(
		'pragma solidity ^0.8.20;\nimport "../Errors.sol";\nabstract contract Base { modifier on() { if (msg.sender == address(0)) revert Zero(); _; } function f() external on {} }\n',
	),
	'C:/Users/A B/app/src/Errors.sol': crlf('pragma solidity ^0.8.20;\nerror Zero();\n'),
	'C:/Users/A B/app/node_modules/@scope/token/Token.sol': 'pragma solidity ^0.8.20;\ncontract Token {}\n',
	'D:/libs/maths/Maths.sol':
		'pragma solidity ^0.8.20;\nlibrary Maths { error Big(uint256 a); function check(uint256 a) internal pure { if (a > 1) revert Big(a); } }\n',
	'C:/Users/A B/app/lib/shared/Shared.sol': 'pragma solidity ^0.8.20;\nabstract contract Shared { event Seen(); }\n',
}
const read = (/** @type {string} */ p) => /** @type {Record<string, string>} */ (tree)[p.replaceAll('\\', '/')] ?? ''
const options = {
	path: win32,
	read,
	isFile: (/** @type {string} */ p) => read(p) !== '',
	remappings: { '@maths/': 'D:\\libs\\maths\\' },
	libs: ['C:\\Users\\A B\\app\\lib'],
}
const engine = (/** @type {any} */ extra = {}) =>
	createEngine({ ...options, fallback: () => Promise.reject(new Error('unused')), ...extra })

test('drive letters, backslashes, spaces, remappings across drives and CRLF resolve to forward-slash ids', () => {
	const result = engine().tryLoad('C:\\Users\\A B\\app\\src\\Vault.sol')
	assert.ok('code' in result, JSON.stringify(result))
	assert.deepEqual(result.files.toSorted(), Object.keys(tree).toSorted())
	assert.match(result.code, /error Big\(uint256 a\)/)
	assert.match(result.code, /error Zero\(\)/)
	assert.match(result.code, /First line second line/)
	assert.ok(!result.code.includes('\r'))
})

test('backslash and forward-slash ids give the same module', () => {
	const e = engine()
	assert.deepEqual(e.tryLoad('C:/Users/A B/app/src/Vault.sol'), e.tryLoad('C:\\Users\\A B\\app\\src\\Vault.sol'))
})

test('solc accepts the sources under their Windows names and agrees', async () => {
	/** @type {any[]} */
	const jobs = []
	const e = engine({
		confirmer: { confirm: async (/** @type {any} */ job) => jobs.push(job) && { id: job.id, ok: true } },
	})
	assert.ok('code' in e.tryLoad('C:\\Users\\A B\\app\\src\\Vault.sol'))
	const [job] = jobs
	const { contracts, error } = bySolc(job.sources, job.id)
	assert.equal(error, undefined)
	assert.equal(job.expected, JSON.stringify(contracts))
})

test('the generated module does not depend on the host path flavour', () => {
	const posix = Object.fromEntries(
		Object.entries(tree).map(([name, text]) => [name.replace(/^([CD]):/, (_, d) => `/${d.toLowerCase()}`), text]),
	)
	const there = byFrontEnd(posix, '/c/Users/A B/app/src/Vault.sol', {
		remappings: { '@maths/': '/d/libs/maths/' },
		libs: ['/c/Users/A B/app/lib'],
	})
	const here = byFrontEnd(tree, 'C:\\Users\\A B\\app\\src\\Vault.sol', { ...options })
	assert.deepEqual(here, there)
})

test('negative control: POSIX path rules cannot resolve the Windows tree', () => {
	const result = engine({ path: undefined }).tryLoad('C:\\Users\\A B\\app\\src\\Vault.sol')
	if (process.platform !== 'win32') assert.ok('abstained' in result)
})
