// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;
/// File event doc
event FileEv(uint a);
/// @notice file err
/// second line
error FileErr(uint256 code, P s);
error Overl(uint a);
struct S { uint a; address payable[] b; mapping(uint=>uint) m; }
struct P { uint8 x; bytes y; E e; I i; T t; uint[] arr; string s; P2 p2; }
struct P2 { int z; }
enum E {A,B}
type T is uint128;
interface I { /** @notice does f
 * more text
   * @param x an x
   */ function f(P calldata x) external returns (bool); 
   /// plain doc here
   /// line two
   function g(uint) external view; }
library L {
  struct LS { uint a; }
  enum LE { X }
  error LErr(string);
  event LEv(address indexed who, P2 p);
  function a(LS storage s, LE e, I i, T t, P2 memory p, uint[] storage arr, uint[3] memory q) public {}
  function m(mapping(address => uint[]) storage mm) external {}
  function intl(uint x) internal { if (x>1) revert LErr("a"); emit LEv(msg.sender, P2(1)); }
  function unused() internal { revert Overl(1); }
  function sel() internal pure returns (bytes4) { return FileErr.selector; }
}
/// @title Hello
/// @notice Contract notice
/// @dev dev
abstract contract Base is I {
  uint constant N = 2**3 + 1;
  /// my constructor
  constructor(uint a) payable { L.intl(a); }
  function f(P calldata x) external virtual returns (bool) { return true; }
  /** 
   @notice   var doc  */
  mapping(address owner => mapping(uint256 id => P)) public vals;
  uint256[N][] public arrs;
  uint public constant K = 1;
  T public immutable tt = T.wrap(1);
  function(uint) external pure returns (uint) public fp;
  function over(uint) public {} function over(address) public {} function over(bytes32) public {} function over(bool) public {} 
  function useSel() external { L.sel(); require(msg.sender!=address(0), Overl(3)); emit FileEv(1);}
  fallback() external payable {} receive() external payable {}
}
contract Derived is Base(1) { 
  function g(uint) external view {} 
  function f(P calldata x) external override returns (bool) { return false; }
  function h(function(uint) external pure returns (uint) q, E e) internal {}
  function ext(function(uint) external pure returns (uint) q) external {}
}
