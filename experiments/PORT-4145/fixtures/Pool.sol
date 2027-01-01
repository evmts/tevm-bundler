// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Constant-product pool with an off-by-design rounding bug behind a flag, so a
/// property test has something real to find.
contract Pool {
	uint112 public reserve0;
	uint112 public reserve1;
	uint32 public swaps;
	uint256 public immutable feeBps;
	bool public immutable buggy;
	string public label;

	error KDecreased();

	constructor(uint112 r0, uint112 r1, uint256 fee, bool bug, string memory name) {
		reserve0 = r0;
		reserve1 = r1;
		feeBps = fee;
		buggy = bug;
		label = name;
	}

	function k() public view returns (uint256) {
		return uint256(reserve0) * reserve1;
	}

	function swap0For1(uint112 amountIn) external returns (uint256 out) {
		uint256 inAfterFee = uint256(amountIn) * (10_000 - feeBps);
		uint256 numerator = inAfterFee * reserve1;
		uint256 denominator = uint256(reserve0) * 10_000 + inAfterFee;
		out = numerator / denominator;
		// The bug rounds in the trader's favour, but only for rare remainders.
		if (buggy && numerator % denominator > (denominator / 1000) * 999) out += 1;
		reserve0 += amountIn;
		reserve1 -= uint112(out);
		swaps++;
	}
}
