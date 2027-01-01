// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
interface IT { function f() external; }
struct SS { uint a; }
library L {
  struct D { uint a; }
  enum K { X, Y }
  /// @notice n1
  function a1(uint x) public pure returns (uint) { return x; }
  /// @notice n2
  function a2(uint x) external view returns (uint) { return x; }
  function a3(uint x) external { }
  /// @notice n4
  function a4(D memory d, K k, IT t, SS[] calldata q, K[2] memory kk) external view returns (K) { return k; }
  /// @notice n5
  function a5(D storage d) external view returns (uint) { return d.a; }
  /// @notice n6
  function a6(uint[] storage d, mapping(uint => K) storage m) external view returns (uint) { return 1; }
  function a7() external view returns (D storage d) { assembly { d.slot := 0 } }
}
/// @notice   base   notice  
/// @dev hello
/// more dev
/// @notice again
interface I1 { 
  /// @notice g doc
  function g(uint x) external returns (uint);
  /** @notice h doc */
  function h(uint x) external;
  /**
   *  k doc
   *  second line
   *
   *  after blank
   * @return r hi
   */
  function k() external returns (uint);
  /// v doc
  function v() external returns (uint);
  /// w doc
  function w(uint a) external returns (uint);
  /**@notice tight*/
  function z() external;
  /** a
      b no star
   	c tab
  */
  function y() external;
}
interface I2 { /// @notice g doc i2
  function g(uint x) external returns (uint); }
abstract contract M is I1, I2 {
  function g(uint x) external virtual override(I1, I2) returns (uint) {}
  function h(uint y) external virtual {}
  function k() external virtual returns (uint) {}
  uint public override v;
  mapping(uint => uint) public override w;
}
abstract contract N is M {
  /// @inheritdoc I1
  function g(uint x) external override returns (uint) {}
  /// @inheritdoc I1
  /// @notice own
  function k() external override returns (uint) {}
  /// @dev only dev
  function h(uint y) external override {}
}
interface Tags {
  /// @custom:legacy
  /// @notice n1
  function a() external;
  /// @custom:legacy @notice n2
  function b() external;
  /// @custom:legacy
  function c() external;
  /// @custom:semver 1.0 @notice inline
  function d() external;
  /// @dev
  /// @notice n5
  function e() external;
  /// @dev x
  /// more
  /// @notice n6 mail x
  function f() external;
  /// @notice
  /// next line
  function g() external;
  /// @notice
  /// 
  /// after gap
  function h() external;
  /**
   ** two stars
   * x
   */
  function i() external;
  /**
   *
   ** two stars tight
   **/
  function j() external;
  /** hi
   **/
  function k() external;
  /** hi
   *** three
   */
  function l() external;
  /** hi
   ****************/
  function m() external;
  /******** 
   * eight
   ********/
  function n() external;
  /// @notice a
  /// @param x hi
  /// tail
  /// @notice b
  function o(uint x) external;
  /**
   * @notice trail   
   *   
   */
  function p() external;
  /** 
   * @dev me
   * @notice	tabbed
   */
  function q() external;
}
