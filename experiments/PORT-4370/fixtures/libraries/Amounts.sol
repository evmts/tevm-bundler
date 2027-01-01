// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

type Amount is uint128;

/// @notice Raised by a free function, two calls away from any contract.
error Negative(int256 value);
error NeverRaised();

using {add as +, unwrap} for Amount global;

function add(Amount a, Amount b) pure returns (Amount) {
    return Amount.wrap(Amount.unwrap(a) + Amount.unwrap(b));
}

function unwrap(Amount a) pure returns (uint256) {
    return Amount.unwrap(a);
}

library Amounts {
    enum Rounding { Down, Up }

    /// @notice Rounded away from zero.
    error Rounded(Rounding mode, Amount amount);
    event Unused(uint256 value);
    event Converted(Rounding indexed mode);

    function toAmount(int256 value) internal returns (Amount) {
        if (value < 0) revert Negative(value);
        emit Converted(Rounding.Up);
        return Amount.wrap(uint128(uint256(value)));
    }

    function toAmount(uint256 value, Rounding mode) internal pure returns (Amount amount) {
        amount = Amount.wrap(uint128(value));
        if (mode == Rounding.Up) revert Rounded(mode, amount);
    }

    function describe(Rounding mode, Amount[] memory amounts) public pure returns (bytes memory) {
        return abi.encode(mode, amounts);
    }

    function neverCalled() internal pure {
        revert NeverRaised();
    }
}
