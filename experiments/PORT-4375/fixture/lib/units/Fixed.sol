// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

library Fixed {
    function toRaw(uint256 whole, uint8 decimals) internal pure returns (uint256) {
        return whole * 10 ** decimals;
    }
}
