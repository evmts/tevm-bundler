// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Owned} from "./Owned.sol";

/// @notice Counts things
contract Counter is Owned {
	struct Step {
		address by;
		uint64 amount;
	}

	uint256 public count;
	mapping(address who => Step[]) public steps;

	event Counted(address indexed by, uint256 value);

	/// @notice Adds to the count
	function increment(uint64 by) external returns (uint256) {
		steps[msg.sender].push(Step(msg.sender, by));
		count += by;
		emit Counted(msg.sender, count);
		return count;
	}

	function reset() external onlyOwner {
		count = 0;
	}
}
