// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { Asset as Token, Terms, Price, Fees } from "./lib/Terms.sol";
import * as Shared from "./lib/Terms.sol";
import "./lib/Owned.sol";

/// Free errors reach the ABI only when a contract uses them.
error Closed(uint256 closedAt);
error NeverUsed();

/**
 * @title Market
 * @notice Lists assets and
 *   takes offers.
 * @dev Exercises every declaration form the generator prints.
 */
contract Market is Owned {
	using Fees for Terms;

	enum Phase {
		Draft,
		Open,
		Done
	}
	struct Offer {
		address from;
		Price price;
		Terms[] terms;
		mapping(address => bool) seen;
		uint256[] history;
		bytes note;
	}

	uint256 constant SLOTS = 2 ** 3 - (6 / 2) * 2;
	uint256 public immutable opened;
	/// @notice Offers by asset and bidder
	mapping(Token asset => mapping(address bidder => Offer offer)) public offers;
	Phase[] public phases;
	mapping(bytes4 => function(uint256) external view returns (bool)) public hooks;

	event Listed(address indexed asset, Price price, Terms[SLOTS] terms);
	event Trace(bytes32 indexed, string) anonymous;

	modifier whileOpen() {
		if (block.timestamp < opened) revert Closed(opened);
		_;
	}

	/// @notice Opens the market
	constructor(uint256 at, Shared.Terms memory terms) payable Owned(msg.sender) {
		opened = at;
		terms.check();
	}

	/// @notice Takes `amount` for the sender
	/// @param amount how much
	function take(uint256 amount) external payable whileOpen returns (Terms memory best, Phase) {}

	function take(uint256 amount, address to) external whileOpen {}

	function take(Price price) public pure returns (Price) {
		return price;
	}

	/// @inheritdoc Owned
	function transferOwnership(address next) public override {
		super.transferOwnership(next);
		emit Trace(bytes32(0), "moved");
	}

	function _hidden() internal {}

	fallback(bytes calldata input) external payable returns (bytes memory) {
		return input;
	}

	receive() external payable {}
}

abstract contract class {
	constructor(uint256 skipped) {}

	function count() external virtual returns (uint256[][3] memory);
}

interface createContract {
	/** Quotes and `backticks` ${stay} "inert" */
	function run(bytes calldata data) external;
}

library __proto__ {
	/// @notice listed: read only and by value
	function twice(uint256 x) external pure returns (uint256) {
		return x * 2;
	}

	/// @notice documented but not listed
	function push(uint256[] storage list) external {
		list.push(1);
	}
}
