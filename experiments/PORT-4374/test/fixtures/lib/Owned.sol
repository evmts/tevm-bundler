// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Owned {
	/// @notice Current owner
	address public owner;

	event OwnerChanged(address indexed from, address indexed to);
	error NotOwner(address caller);

	constructor(address first) {
		owner = first;
	}

	/// @notice Hands the contract to `next`
	/// @param next new owner
	function transferOwnership(address next) public virtual {
		if (msg.sender != owner) revert NotOwner(msg.sender);
		emit OwnerChanged(owner, next);
		owner = next;
	}
}
