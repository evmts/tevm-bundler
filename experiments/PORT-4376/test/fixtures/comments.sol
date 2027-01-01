// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
interface D {
  /*** three x */
  function a() external;
  /**** four x */
  function b() external;
  /***
   * next
   */
  function c() external;
  /// old
  /*** three keeps? */
  function d() external;
  /// old2
  /* plain */
  function e() external;
  /// old3
  // plain
  function f() external;
  /// old4

  /// new4
  function g() external;
  /// old5
  function h() /* c */ external;
  /** x */ /** y */
  function i() external;
  /** */
  function j() external;
  /// old6
  /** */
  function k() external;
  /// old7
  /**/
  function l() external;
  /** a
   *
   *b
   *
  */
  function m() external;
  /**	a	b	
	*	c	*/
  function n() external;
  //// four
  function o() external;
  /// five
  //// six
  /// seven
  function p() external;
  ///
  /// eight
  function q() external;
  /// é ünï “quotes”
  function r() external;
}
