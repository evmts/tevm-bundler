import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fixture } from '../bench/setup.mjs'
import { listFiles, loadSolc, readText } from '../src/deps.mjs'
import { createImportResolver, SolidityIndex } from '../src/index.mjs'
import { parse } from '../src/syntax.mjs'

const indexOf = (files) =>
	new SolidityIndex({
		read: (file) => files[file],
		resolveImport: createImportResolver({ exists: (file) => file in files }),
	})
const abiOf = (source, name = 'C') => indexOf({ '/a.sol': source }).abis('/a.sol').get(name)
const sorted = (value) =>
	Array.isArray(value)
		? value.map(sorted)
		: value && typeof value === 'object'
			? Object.fromEntries(
					Object.entries(value)
						.sort(([a], [b]) => (a < b ? -1 : 1))
						.map(([k, v]) => [k, sorted(v)]),
				)
			: value
const canonical = (abi) => abi.map((item) => JSON.stringify(sorted(item))).sort()
const compile = (sources) =>
	JSON.parse(
		loadSolc().compile(
			JSON.stringify({
				language: 'Solidity',
				sources: Object.fromEntries(Object.entries(sources).map(([file, content]) => [file, { content }])),
				settings: { outputSelection: { '*': { '*': ['abi'] } } },
			}),
		),
	)

test('ABIs of the fixture equal the ones solc emits', () => {
	const files = Object.fromEntries(
		listFiles(path.join(fixture, 'contracts'), '.sol').map((file) => [file, readText(file)]),
	)
	const index = indexOf(files)
	const { contracts } = compile(files)
	let compared = 0
	for (const [file, byName] of Object.entries(contracts)) {
		for (const [name, { abi }] of Object.entries(byName)) {
			assert.deepEqual(canonical(index.abis(file).get(name).abi), canonical(abi), name)
			compared++
		}
	}
	assert.equal(compared, 5)
})

test('ABI details that solc treats specially', () => {
	const source = `pragma solidity ^0.8.20;
type Id is uint64;
interface Hooks { function run(uint256 a) external; }
library Lib {
    error Inner(Id id); event Seen(uint256 a); error Unused();
    function run(Hooks, bool) internal { emit Seen(1); revert Inner(Id.wrap(1)); }
}
abstract contract A { constructor(uint256 a) {} function f() public virtual returns (uint) { return 1; } }
contract C is A(1) {
    using Lib for Hooks;
    struct S { uint8 a; uint256[] skipped; Id b; }
    uint256 constant N = 2 + 1;
    mapping(address owner => mapping(Id id => uint256 balance)) public named;
    mapping(address => S[]) public structs;
    uint256[N] public fixedSize;
    function () external public callback;
    function (uint, bytes memory) external view returns (Id, string memory) public second;
    function f() public override returns (uint) { return super.f(); }
    function g(address payable to, S[N][] calldata) external {}
    function h(Hooks hooks) external { hooks.run(true); }
    receive() external payable {}
}`
	const { contracts, errors = [] } = compile({ '/a.sol': source })
	assert.deepEqual(
		errors.filter(({ severity }) => severity === 'error'),
		[],
	)
	for (const name of ['A', 'C', 'Lib', 'Hooks']) {
		assert.deepEqual(canonical(abiOf(source, name).abi), canonical(contracts['/a.sol'][name].abi), name)
	}
})

test('an unresolved type is reported, not guessed', () => {
	assert.match(abiOf('contract C { function f(Missing m) public {} }').error, /unresolved type/)
	assert.match(abiOf('contract C is Missing { }').error, /unresolved base 'Missing'/)
})

const valid = `contract C {
    uint256 x;
    function a() public { x = 1; if (x > 0) { x = 2; } }
    function b(uint256 p) external returns (bool) { return p > x; }
}
contract D { function c() public {} }`

test('declarations survive damage inside a body, and the damage is reported', () => {
	const damaged = {
		'missing semicolon': valid.replace('x = 1;', 'x = 1'),
		'missing brace': valid.replace('x = 2; }', 'x = 2;'),
		'extra brace': valid.replace('x = 2; }', 'x = 2; }}'),
		'dangling member': valid.replace('x = 1;', 'x.'),
		'open call': valid.replace('x = 1;', 'foo(x, '),
		'open string': valid.replace('x = 1;', 'string memory s = "abc;'),
		'half a declaration': valid.replace('x = 1;', 'uint256'),
	}
	assert.equal(parse(valid, 'a').errors.length, 0)
	for (const [name, source] of Object.entries(damaged)) {
		const unit = parse(source, 'a')
		assert.ok(unit.errors.length, `${name} is reported`)
		const names = unit.decls.map((decl) => `${decl.name}:${decl.members.map((member) => member.name).join()}`)
		assert.deepEqual(names, ['C:x,a,b', 'D:c'], name)
	}
})

test('reading any prefix or any single deletion of a file terminates', () => {
	const source = readText(path.join(fixture, 'contracts/Shop.sol'))
	for (let i = 0; i <= source.length; i++) {
		parse(source.slice(0, i), 'a')
		parse(source.slice(0, i) + source.slice(i + 1), 'a')
	}
})

test('damage in a declaration is told apart from damage in a body', () => {
	assert.equal(parse(valid.replace('x = 1;', 'x = '), 'a').damagedSurface, false)
	assert.equal(parse(valid.replace('b(uint256 p)', 'b(uint256 p'), 'a').damagedSurface, true)
})

test('an edit recomputes only the files that can observe it', () => {
	const files = {
		'/a.sol': 'contract A {}',
		'/b.sol': 'import "./a.sol"; contract B is A {}',
		'/c.sol': 'contract C {}',
	}
	const index = indexOf(files)
	const before = Object.keys(files).map((file) => index.bind(file))
	index.setFile('/a.sol', 'contract A { uint256 public x; }')
	const after = Object.keys(files).map((file) => index.bind(file))
	assert.notEqual(after[0], before[0])
	assert.notEqual(after[1], before[1])
	assert.equal(after[2], before[2])
	assert.equal(index.abis('/b.sol').get('B').abi[0].name, 'x')
})

test('import cycles, aliases and modules resolve', () => {
	const index = indexOf({
		'/a.sol': 'import {B as Other} from "./b.sol"; contract A { Other b; }',
		'/b.sol': 'import * as M from "./a.sol"; contract B { M.A a; }',
	})
	for (const file of ['/a.sol', '/b.sol']) assert.deepEqual(index.bind(file).unresolved, [])
	assert.equal(index.bind('/a.sol').refs.at(-1).decl.name, 'B')
	assert.equal(index.bind('/b.sol').refs.at(-1).decl.name, 'A')
})

test('a remapping cannot leave its target directory', () => {
	const resolve = createImportResolver({
		exists: () => true,
		remappings: { 'lib/': '/safe/lib/', 'lib/x/': '/safe/x/' },
	})
	assert.equal(resolve('/a.sol', 'lib/x/y.sol'), '/safe/x/y.sol')
	assert.equal(resolve('/a.sol', 'lib/$&.sol'), '/safe/lib/$&.sol')
	assert.equal(resolve('/a.sol', 'lib/../../secret.sol'), undefined)
	assert.equal(resolve('/a.sol', 'lib/../lib-evil/y.sol'), undefined)
})
