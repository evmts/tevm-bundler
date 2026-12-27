// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// Type error for the build diagnostic test.
contract Broken {
    uint256 public count = "invalid";
}
