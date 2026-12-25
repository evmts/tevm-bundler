pragma solidity ^0.8.0;
contract D {
  /** a
   ** b
   */
  function f1() public {}
  /**
   ** b
   */
  function f2() public {}
  /** a
   *** b
   */
  function f3() public {}
  /** a
   **b
   c
   */
  function f4() public {}
  /// a
  ///
  /// b
  function f5() public {}
  /// a
  ///
  ///b
  function f6() public {}
  /** a

     b

   */
  function f7() public {}
  /** @notice a
   * **
   */
  function f8() public {}
  /** a
   *	tab
   **/
  function f9() public {}
  /** a
   *  
   * b
   */
  function f10() public {}
  /** a **
   * b
   */
  function f11() public {}
  /// a
  /// 
  ///
  /// b
  function f12() public {}
  /** a

   * b
   */
  function f13() public {}
  /// a zz
  function f14() public {}
  /// @dev x
  /// 
  /// @notice   y	
  function f15() public {}
}
library Lb { 
  function a(uint) external view {}
  function b(uint[] storage) external pure {}
  function c(mapping(uint=>uint) storage) external view {}
  function d(uint[] storage q) external view returns (uint[] storage x) {x=q;}
}
