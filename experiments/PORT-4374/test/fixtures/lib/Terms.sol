// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

type Price is uint128;

struct Asset20 {
	address token;
	uint8 decimals;
}

interface Asset {
	event Moved(address indexed from, uint256 amount);
}

struct Terms {
	Asset20 asset;
	uint64[2] window;
	Price floor;
}

library Fees {
	/// @notice The offered window is empty
	error EmptyWindow(uint64 from, uint64 to);

	function check(Terms memory terms) internal pure {
		if (terms.window[0] >= terms.window[1]) revert EmptyWindow(terms.window[0], terms.window[1]);
	}
}
