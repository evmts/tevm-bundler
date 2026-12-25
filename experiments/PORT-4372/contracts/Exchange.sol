// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

enum Side { Buy, Sell }

struct Leg { address token; uint256 amount; }
struct Order { address maker; Leg[] legs; uint48 expiry; Side side; }

/// @notice Matches signed orders.
/// @dev Written for this experiment; not audited and not for deployment.
contract Exchange {
	event Filled(address indexed maker, uint256 amount);
	/// @notice A relayed call failed. solc accepts `error` as a parameter name.
	event RelayFailed(address indexed target, string error);
	error Expired(uint48 expiry);

	mapping(address => uint256) public filled;
	address public immutable operator;

	constructor(address operator_, uint256 seed) payable { operator = operator_; filled[operator_] = seed; }
	receive() external payable {}

	/// @notice Fills one order for up to `amount` units.
	/// @param order The signed order.
	/// @param amount The most the caller will take.
	/// @return taken The amount filled.
	function fill(Order calldata order, uint256 amount) external returns (uint256 taken) {
		if (order.expiry < block.timestamp) revert Expired(order.expiry);
		filled[order.maker] += amount;
		emit Filled(order.maker, amount);
		return amount;
	}

	function cancel(uint256 id) external {}
	function cancel(bytes32 hash, bool force) external {}

	/// @notice Quotes a grid of orders.
	function quote(Order[2][] calldata grid, bytes4 tag) external pure returns (uint256 total, bytes4) { return (grid.length, tag); }

	/// @notice Reports a failure from another chain.
	function report(address target, string calldata error) external { emit RelayFailed(target, error); }
}

/// @notice An external library keeps its enum type name in the ABI.
library Sides {
	function flip(Side side) external pure returns (Side) { return side == Side.Buy ? Side.Sell : Side.Buy; }
}

interface IQuoter { function quoteSingle(address token, uint256 amount) external view returns (uint256); }
