/** Small programs that isolate one rule each; `solc` is the oracle for all of them. */
export const cases = {
	'natspec whitespace': `/** one
 * two
 */
contract A { /** @notice a
  *   indented
  *
  *  after blank
  */ function a() external {}
 /// x
 /// y
 function b() external {}
 /// @notice p
 ///q
 ///
 /// r
 function c() external {}
 /** @notice s   */ function e() external {}
 /// @dev z
 /// @notice n1
 /// @notice n2
 function h() external {}
 /// first

 /// second
 function l() external {}
 /// @custom:legacy
 /// @notice swallowed by the tag above
 function s() external {}
 /// @notice
 /// next line
 function t() external {}
 /*** not a doc */ function r() external {}
 /// @notice var note
 uint public v;
}`,
	'abstract constructor notice': `abstract contract A {
 /// @notice builds
 constructor(uint a) {} }`,
	'one event declared in two libraries': `library K { event E(uint a); function k() internal { emit E(1); } }
library L { event E(uint a); function l() external { K.k(); emit E(2); } } contract C { event E(uint a); function f() external { K.k(); } }`,
	'natspec inheritance': `interface I {
 /// @notice from I
 function a(uint x) external;
 /// @notice bI
 function b(uint x) external;
 /// @notice v
 function v() external view returns (uint);
 /// evt
 event E(uint a);
 /// err
 error R();
}
interface J {
 /// @notice from J
 function a(uint x) external;
}
contract C is I, J { function a(uint x) external override(I, J) {} function b(uint y) external {} uint public v;
 /// @notice ctor
 constructor(uint q) {} }
contract D is I, J {
 /// @inheritdoc J
 function a(uint x) external override(I, J) {}
 /// @dev only dev
 function b(uint x) external {}
 /// @inheritdoc I
 uint public v; }
contract E2 is I { function a(uint x) external { revert R(); } function b(uint x) external { emit I.E(1); }
 function v() external pure returns (uint) { return 1; } }`,
	'types and getters': `type T is uint128; enum G { A, B } struct P { uint a; T t; G[2] g; Q[] q; } struct Q { address payable z; C c; }
uint constant N = 2 ** 3;
contract C { uint constant M = N * 2 + 1; struct S { uint[M] a; mapping(uint => uint) m; string s; bytes b; P p; T t; }
 S public s; mapping(address owner => mapping(uint => S)) public ms; P[][3] public ps;
 mapping(uint a => mapping(uint b => uint c) d) public m1; mapping(uint a => uint[] b) public m2; mapping(uint a => P b) public m3; T[] public ts;
 function(uint) external view returns (bool) public fn; bytes public by; string[2] public st;
 uint constant DAY = 1 days / 3600; uint[DAY] public d;
 function f(P calldata p, uint[N][] memory u, T t, function(uint, P memory) external payable returns (uint, bool) g,
  C c, address payable ap, G e) external payable returns (P memory, int) {}
 fallback(bytes calldata) external payable returns (bytes memory) {} receive() external payable {}
 event Anon(P indexed p, T[] indexed t, G g) anonymous; event Un(uint, address indexed);
 function over(uint a) external {} function over(address a) external {} function over(bytes32) external {} }`,
	'library functions': `struct Tree { uint v; Tree[] kids; } contract R { Tree public t; }
interface I {} library L { uint public constant K = 1; struct S { uint a; } enum N { A } type U is uint; struct W { S s; N n; I i; }
 function b(W calldata w, S[] memory ss, N[] memory ns, I[] calldata iz) public view returns (W memory) {}
 function s(S storage x) external view {} function w(S memory x) external {} function c(U u) public pure returns (U) { return u; }
 error E(N n, S s, I i); event V(N n, S s); }`,
	'virtual dispatch and super': `library A { error X(); error Y(); error Z(); event Q();
 function x(uint a) internal { a; revert X(); } function y(address a) internal { a; revert Y(); }
 function e() internal { emit Q(); } function z() internal { revert Z(); } }
contract B { function r() internal virtual { A.e(); } function z() public virtual {} modifier md() virtual { _; } }
contract C is B { using A for address; function r() internal virtual override { address(1).y(); }
 function k() external md { super.r(); r(); } modifier md() override { A.x(uint(1)); _; } }
contract D is B { function z() public override { r(); } }
contract F is C { function r() internal override {} }
contract G is C { function r() internal override { B.r(); } }`,
	'errors as arguments and function pointers': `library A { error X(uint a); error P(); function p() internal { revert P(); } }
error Free(); contract C { function a(bool b) external { require(b, A.X(1)); run(A.p); }
 function run(function() internal f) internal { f(); } uint i = init(); function init() internal returns (uint) { revert Free(); } }`,
	'external calls are not followed': `library A { error X(); function p() external { revert X(); } }
contract O { uint public n; error OE(); constructor() { revert OE(); } function g() external { revert OE(); } }
contract C { O o; function f(O z) external { new O(); o.g(); o.n(); z.g(); O(address(z)).g(); A.p(); this.f(z); } }`,
	'private functions and shadowing': `library A { error X(); function p() internal { revert X(); } }
contract B { function h2() private { A.p(); } function u() external virtual { h2(); } }
contract C is B { function h() private {} function v(uint p) external { h(); p; } }
contract D is C { function u() external override { uint h; h; } }`,
	'abstract constructors': `abstract contract A { constructor(uint a) { revert L.Q(); } }
library L { error Q(); error W(); function w() internal returns (uint) { revert W(); } }
contract B is A(L.w()) {} contract C is A { constructor() A(1) {} } abstract contract G is A {}`,
	'lexical traps': `contract C layout at 0x10 { uint transient t; string constant S = unicode"héé } {";
 function f() external { string memory a = 'it\\'s }'; /* } */ // }
 assembly ("memory-safe") { let x := 0 function qq() -> z { z := 1 } } unchecked { uint i; ++i; }
 try this.f() {} catch Error(string memory r) { r; } } function toString() external { uint constructor_; constructor_; } }`,
	'aliased and cyclic imports': {
		'/a.sol': `import * as X from "/b.sol"; import { S as R, L } from "/b.sol"; import "/c.sol" as Y; import "/d.sol";
contract C is X.B { function f(R memory r, X.S memory s, Y.S memory y, DD d) external { L.q(); X.free(); Y.X2.go(); } }`,
		'/b.sol': `error EB(); struct S { uint a; } library L { function q() internal { revert EB(); } }
function free() { revert EF(); } error EF(); contract B {}`,
		'/c.sol': `import "/a.sol"; struct S { bool b; } library X2 { error GG(); function go() internal { revert GG(); } }`,
		'/d.sol': `import "/e.sol"; import { Q1 } from "/f.sol"; contract D { function d(Q1 memory q) external {} }`,
		'/f.sol': `import "/d.sol"; struct Q1 { uint a; }`,
		'/e.sol': 'enum DD { A }',
	},
}

/** Programs the engine cannot decide. It must say so (`exact: false`); its best guess may differ from `solc`. */
export const undecided = {
	'overload chosen by argument type': `library A { error X(); error Y(); function p(uint a) internal { revert X(); }
 function p(bytes32 a) internal { revert Y(); } } contract D { function f() external { A.p(uint(1)); } }`,
	'user-defined operator that can revert': `type T is uint; error Ov();
function add(T a, T b) pure returns (T) { if (T.unwrap(a) > 5) revert Ov(); return b; } using { add as + } for T global;
contract C { function a(T x) external pure returns (T) { return x; } }`,
}
