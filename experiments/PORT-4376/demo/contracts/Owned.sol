// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

library Access {
	error NotOwner(address caller);

	function check(address owner) internal view {
		if (msg.sender != owner) revert NotOwner(msg.sender);
	}
}

abstract contract Owned {
	address public owner = msg.sender;

	modifier onlyOwner() {
		Access.check(owner);
		_;
	}
}
