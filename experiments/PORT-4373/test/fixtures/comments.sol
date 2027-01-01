pragma solidity ^0.8.0;
contract D {
  /** a
   * b
   *  c two
   *d nospace
   *
   * e after blank
     f nostar
   */
  function f1() public {}
  /// a

  /// b after empty line
  function f2() public {}
  /// a
  // regular
  /// c
  function f3() public {}
  /// a
  // regular
  function f4() public {}
  //// four
  function f5() public {}
  /// a
  //// four
  /// b
  function f6() public {}
  /*** three stars */
  function f7() public {}
  /// line	tab
  ///no space
  ///	tabstart
  /// 
  /// after empty
  function f8() public {}
  /** first */
  /** second */
  function f9() public {}
  /// @dev d1
  /// d2
  /// @notice n1
  ///   n2
  /// @notice n3
  function f10() public {}
  /// @param x hello
  /// @return y z
  /// trailing
  function f11(uint x) public returns (uint) {}
  /**
    * @notice Notice with trailing spaces   
    *    indented
    */
  function f12() public {}
  /**@notice tight*/
  function f13() public {}
  /**
  text start
  @notice second */
  function f14() public {}
  /** */
  function f15() public {}
  /// quote " and \ back é
  function f16() public {}
  /** **/
  function f17() public {}
  /** x **/
  function f18() public {}
  /**
   * list:
   * * item
   ** dbl
   */
  function f19() public {}
  /// @notice A
  /// @custom:foo bar
  function f20() public {}
  function /** inside */ f21() public {}
  /// ev doc
  event Ev(uint);
  /// @notice err doc
  error Er(uint);
  function u() public { revert Er(1); }
  /// lib
  uint public x;
  /**
   * 
   * @notice   lead
   *
   * para
   *
   */
  function f22() public {}
}
library Lb { struct S {uint a;} enum E{A} type T is uint8;
  /// a doc
  function a(S storage s, E e, interface0 i, T t, S memory p, uint[] storage arr, S[2] calldata r, mapping(uint=>S) storage m, E[] memory es, address payable ap) external view {}
  /// b
  function b(S memory p) public pure returns (E, interface0, T, S memory) {} 
  function c() public {}
}
interface interface0 {}
