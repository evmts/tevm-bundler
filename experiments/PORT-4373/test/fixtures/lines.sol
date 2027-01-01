pragma solidity ^0.8.0;
contract D {
  /// @custom:legacy
  /// @notice lost
  function f1() public {}
  /// @notice
  /// next line
  /// more
  function f2() public {}
  /// @dev
  ///
  /// @notice after
  function f3() public {}
  /**
   * @notice
   * @dev x
   */
  function f4() public {}
  /// a
  /// @custom:x
  ///
  ///   @notice b
  function f5() public {}
  /// @notice	tabbed
  function f6() public {}
}
contract E {
  /// @notice 
  /// @dev swallowed?
  function f1() public {}
  /// 
  /// @notice x
  function f2() public {}
  /// 
  ///   lead
  function f3() public {}
  ///
  /// lead
  function f4() public {}
  /// @dev  
  ///
  ///
  /// text
  /// @notice y
  function f5() public {}
}
