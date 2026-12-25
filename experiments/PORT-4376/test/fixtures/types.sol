// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
type Price is uint128;
error FileErr(uint a);
event FileEv(address indexed who);
/// lib doc
library L {
  struct D { uint a; mapping(uint=>uint) m; }
  enum K { X, Y }
  type T is address;
  error LibErr(K k);
  event LibEv(T t);
  /// @notice pub view
  function pv(D storage d, K k, T t, Price p) public view returns (uint[] storage r) { r = ar(); }
  function ar() internal pure returns (uint[] storage r) { assembly { r.slot := 0 } }
  function ext(uint[] memory x) external returns (uint) { return x.length; }
  function ext2(uint[] calldata x, bytes storage b, D[] storage q) external view returns (uint) { return x.length; }
  function fail(uint a) internal pure { if (a > 1) revert LibErr(K.X); }
  function unused() internal pure { revert FileErr(1); }
}
/** 
 * @title T
 * @notice   Two  spaces
 *   continued line
 *continued3
 * @dev d
 */
contract A {
  struct S { uint a; uint[] arr; mapping(uint => uint) m; string s; L.K k; P p; bytes b; uint[3] f; }
  struct P { int8 x; address payable y; }
  mapping(address owner => mapping(uint256 => S)) public named;
  mapping(address => uint bal) public balances;
  uint public constant C = 3;
  uint public immutable I = 4;
  P[] public ps;
  P public one;
  uint[C * 2 + 1][] public nested;
  Price public price;
  L.T public t;
  function() external returns (uint) public cb;
  function(uint, bytes memory) external view returns (uint, string memory) public cb2;
  A public self;
  address payable public pay;
  //// not a doc
  function f1(P calldata p, P[2][] memory q) external payable virtual returns (P memory, uint named2) { L.fail(1); emit FileEv(msg.sender); }
  /// first
  /// second @notice inline
  ///third
  function f2(uint256 a) public pure virtual {}
  /// over b
  function o(uint a) public {}
  /// over a
  function o(address a) public {}
  function o(uint a, uint b) public {}
  /// ctor doc
  constructor(uint) payable {}
  /// rec
  receive() external payable {}
  fallback(bytes calldata) external returns (bytes memory) {}
  event E(uint indexed a, uint b) anonymous;
  /// ev doc
  event E(uint a);
  /// err doc
  /// @param a hi
  error Z(uint a);
}
abstract contract B is A {
  constructor(uint x) A(x) {}
  function f2(uint256 a) public pure override {}
  function useReq(uint a) public { require(a > 1, L.LibErr(L.K.Y)); emit L.LibEv(L.T.wrap(address(0))); }
}
