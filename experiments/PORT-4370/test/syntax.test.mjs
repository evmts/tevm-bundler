/** Less common syntax, one program per case. Each must be confirmed by solc or refused, never wrong. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createSession } from '../src/index.mjs'
import { check } from '../src/verify.mjs'

const solc = createRequire(import.meta.url)('solc')

/** @type {Record<string, string>} */
const PROGRAMS = {
	abicoder1: 'pragma abicoder v1; contract A { function f(uint a) external {} }',
	abicoder1struct: 'pragma abicoder v1; struct S {uint a;} contract A { function f(uint[] calldata a) external {} }',
	experimental: 'pragma experimental ABIEncoderV2; contract A { function f(uint[][] calldata a) external {} }',
	smt: 'pragma experimental SMTChecker; contract A { }',
	transient: 'contract A { uint transient public t; uint256 public constant X = 1; uint public immutable Y = 2; }',
	layout: 'contract A layout at 0x1234 { uint public x; }',
	layoutExpr: 'uint constant B = 5; contract A layout at B + 1 { uint public x; }',
	erc7201: 'contract A { bytes32 public constant S = bytes32(erc7201("a.b")); function f() external {} }',
	layout7201: 'contract A layout at erc7201("a.b") { uint public x; }',
	unicode:
		'contract A { string public constant s = unicode"héé"; string public t = hex"00ff"; error E(string s); function f() external { revert E(unicode"é"); } }',
	fnTypes:
		'contract A { function (uint256) external returns (bool) public cb; function f(function (address) external view returns (uint) g) external {} }',
	arrays:
		'contract A { uint[2][] public a; uint[][3] public b; mapping(uint => uint[2][]) public c; function f(uint[2][] calldata x, string[3] memory y) public {} }',
	constLen:
		'uint constant N = 3; library K { uint constant M = N * 2; } contract A { uint constant Q = K.M - 1; uint[Q] public a; function f(uint[1 + 2 * 3] calldata x) external {} uint[2**3] public b; uint[1e1] public c; uint[N << 1] public d;uint[7 / 2 * 2] public e; }',
	structGetter:
		'struct S { uint a; uint[] b; mapping(uint=>uint) c; string d; T e; } struct T { uint x; bytes y; } contract A { S public s; mapping(address => S) public m; T[] public ts; }',
	allHidden: 'struct S { uint[] b; uint[] c; } contract A { S public s; }',
	selfRef: 'struct S { S[] kids; } contract A { S s; }',
	freeFnOverload:
		'error E1(); error E2(); function f(uint a) pure { a; revert E1(); } function f(string memory s) pure { s; revert E2(); } contract A { function g() external { f("x"); } }',
	addrPay: 'contract A { function f(address payable a, A b) external payable returns (address payable) { return a; } }',
	anon: 'contract A { event E(uint indexed a, uint indexed b, uint indexed c, uint indexed d) anonymous; }',
	eventOther: 'contract B { event X(uint a); } contract A { function f() external { emit B.X(1); } }',
	eventIface:
		'interface I { event X(uint a); error Z(); } contract A { function f() external { emit I.X(1); revert I.Z(); } }',
	sameEvent:
		'library L { event X(uint a); function g() internal { emit X(1); } } contract A { event X(uint a); function f() external { emit X(1); L.g(); } }',
	newC: 'error Q(); contract B { constructor() { revert Q(); } } contract A { function f() external { new B(); } }',
	stateInit: 'error Q(); function h() pure returns (uint) { revert Q(); } contract A { uint x = h(); }',
	modArgs:
		'error Q(); function h() pure returns (uint) { revert Q(); } contract A { modifier m(uint a) { _; } function f() external m(h()) {} }',
	baseArgs:
		'error Q(); function h() pure returns (uint) { revert Q(); } contract B { constructor(uint a) {} } contract A is B(h()) { }',
	baseArgs2:
		'error Q(); function h() pure returns (uint) { revert Q(); } contract B { constructor(uint a) {} } contract A is B { constructor() B(h()) {} }',
	deadPrivate: 'error Q(); contract A { function h() private pure { revert Q(); } }',
	fnPointer:
		'error Q(); contract A { function h() internal pure { revert Q(); } function f() external { function() internal pure p = h; p(); } }',
	fnPtrState: 'error Q(); contract A { function() internal pure p = h; function h() internal pure { revert Q(); } }',
	cond: 'error Q(); error R(); contract A { function f(bool b) external { b ? h() : i(); } function h() internal pure { revert Q(); } function i() internal pure { revert R(); } }',
	requireErr:
		'error Q(uint a, string b); contract A { function f(bool b) external { require(b, Q(1, "x")); require(b, Q({b: "y", a: 2})); } }',
	dupErr:
		'error Q(uint a); contract B { error Q(uint b); } contract A { error Q(uint c); function f() external { revert B.Q(1); } }',
	udvtOps:
		'type T is int8; using { neg as -, eq as == } for T global; error N(); function neg(T a) pure returns (T) { a; revert N(); } function eq(T a, T b) pure returns (bool) { return T.unwrap(a)==T.unwrap(b); } contract A { function f(T a) external returns (bool) { return -a == a; } }',
	usingFor:
		'error Q(); library L { function x(uint a) internal { a; revert Q(); } } contract B { using L for uint; } contract A is B { function f(uint a) external { a.x(); } }',
	usingInherit:
		'error Q(); library L { function x(uint a) internal { a; revert Q(); } } contract A { using L for uint; function f(uint8 a) external { uint(a).x(); } }',
	implicitAttach:
		'error Q(); library L { function x(uint a) internal { a; revert Q(); } } contract A { using L for uint; function f(uint8 a) external { a.x(); } }',
	iface:
		'interface I { function f() external; } interface J is I { function f() external override; } abstract contract A is J { function f() external virtual override; }',
	namedMap: 'contract A { mapping(address user => mapping(uint256 id => bool ok) inner) public m; }',
	returnNames: 'contract A { function f() external returns (uint a, uint) { } }',
	assemblyRevert:
		'error Q(); contract A { function f() external { assembly ("memory-safe") { let s := "}" /* } */ // }\n revert(0, 0) } } }',
	strBrace:
		'error Q(); contract A { function f() external { string memory s = "}"; string memory t = \'{\'; s; t; revert Q(); } }',
	comments: 'contract A { /* { */ function f(/* a */ uint /* b */ a) external /** doc */ {} }',
	crlf: 'contract A {\r\n /// @notice one\r\n /// two\r\n function f() external {}\r\n}',
	cr: 'contract A {\r /// @notice one\r /// two\r function f() external {}\r}',
	dollar: 'contract $A { function $f(uint _$a) external {} }',
	kw: 'contract A { function f(uint error, uint from, uint global, uint layout, uint at, uint transient, uint revert_) external {} }',
	enumBig: 'enum E {A,B} contract A { function f(E[] calldata e, E x) external returns (E) {} event Ev(E indexed e); }',
	libPublicStorage:
		'library L { struct S { uint a; } function f(S storage s, mapping(uint=>S) storage m, uint[] storage a) public view returns (uint) {} function g(S memory s) public pure returns (S memory) {} error E(S s); }',
	immutFn: 'contract A { function f() external pure virtual returns (bytes4) { return this.f.selector; } }',
	thisCall:
		'error Q(); contract A { function f() public { this.g(); } function g() public { h(); } function h() internal { revert Q(); } }',
	superMulti:
		'error Q(); error R(); contract X { function f() public virtual {} } contract B is X { function f() public virtual override { super.f(); revert Q(); } } contract C is X { function f() public virtual override { super.f(); if(true) revert R(); } } contract A is B, C { function f() public override(B, C) { super.f(); } }',
	tryCatch:
		'interface I { function f() external returns (uint); } error Q(uint a); contract A { function g(I i) external { try i.f() returns (uint a) { revert Q(a); } catch Panic(uint c) { c; } catch (bytes memory b) { b; } } }',
	unchecked:
		'error Q(); contract A { function g() external { unchecked { do { if (true) revert Q(); } while (true); } } }',
	numbers:
		'contract A { uint public a = 1_000; uint public b = 1 ether + 2 days; uint c = .5 ether; uint d = 0xAbCd; function f() external { uint x = 1e18; x.y; } }',
	weirdSpace: 'contract A{function f(uint a)external pure returns(uint){return a;}}',
	nul: 'contract A { string s = "\\u00e9\\x41\\n"; }',
	overrideVar:
		'interface I { /// @notice doc\n function x(uint a) external view returns (uint); } contract A is I { mapping(uint => uint) public override x; }',
	codeInDoc:
		'/// @notice `x`\n/// @author me\n/// @title t\ncontract A { /// @notice Hi `a`\n/// @param a the a\n/// @return b the b\n function f(uint a) external returns (uint b) {} }',
	delegate:
		'contract A { function f(address a) external { (bool ok, bytes memory r) = a.delegatecall{gas: 5}(""); (ok, r) = a.call{value: 1, gas: 2}(""); ok; r; payable(a).transfer(1); } }',
}
/** Programs solc accepts and the front end declines. */
const REFUSED = ['abicoder1', 'abicoder1struct']
/** Programs with type errors, which only a compiler reports. */
const INVALID = ['unicode', 'constLen', 'allHidden', 'usingFor', 'implicitAttach', 'numbers']

test('less common syntax is exact or refused', () => {
	for (const [name, program] of Object.entries(PROGRAMS)) {
		const code = `pragma solidity ^0.8.20;${program}`
		const { status, artifacts } = createSession({ readFile: () => code }).analyze('/v/a.sol')
		const verdict = check(solc, '/v/a.sol', { '/v/a.sol': { code, imports: [] } }, artifacts)
		if (INVALID.includes(name)) assert.equal(verdict.status, 'rejected', name)
		else if (REFUSED.includes(name)) assert.equal(status, 'unsupported', name)
		else {
			assert.equal(status, 'exact', name)
			assert.equal(verdict.status, 'confirmed', name)
		}
	}
})
