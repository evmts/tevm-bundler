// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

library Fees {
    function take(uint256 amount) internal pure returns (uint256) {
        return amount / 100;
    }
}
