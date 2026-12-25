// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Fee arithmetic in basis points.
library Fees {
    struct Schedule {
        uint16 bps;
        address collector;
    }

    error FeeTooHigh(uint16 bps);

    uint256 internal constant DENOMINATOR = 10_000;

    function cut(uint256 amount, Schedule memory schedule) internal pure returns (uint256 fee) {
        if (schedule.bps > DENOMINATOR) revert FeeTooHigh(schedule.bps);
        fee = (amount * schedule.bps) / DENOMINATOR;
    }

    function rest(uint256 amount, uint256 fee) internal pure returns (uint256) {
        return amount - fee;
    }
}
