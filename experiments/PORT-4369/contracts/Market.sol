// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Escrow for goods sold in lots.
contract Market {
	enum Phase { Open, Funded, Settled }

	struct Price {
		address token;
		uint256 amount;
	}

	struct Lot {
		uint256 id;
		Price price;
		uint48 closesAt;
		bytes32[2] tags;
	}

	struct Item {
		address token;
		uint256 amount;
	}

	struct Order {
		address maker;
		Item[] offered;
		uint48 expiry;
	}

	struct Receipt {
		Lot lot;
		address buyer;
		Phase phase;
	}

	error LotClosed(uint256 id, uint48 closedAt);
	error WrongPrice(Price expected, Price received);

	event LotListed(uint256 indexed id, address indexed seller, Price price);
	event LotSettled(uint256 indexed id, address buyer);

	mapping(uint256 => Lot) private lots;
	mapping(uint256 => Receipt) private receipts;
	uint256 public count;

	constructor(address payable owner, uint16 feeBps) payable {
		require(owner != address(0) && feeBps <= 10_000, "bad setup");
	}

	/// @notice Lists a lot and returns its id.
	function list(Lot calldata lot) external returns (uint256 id) {
		id = ++count;
		lots[id] = lot;
		lots[id].id = id;
		emit LotListed(id, msg.sender, lot.price);
	}

	/// @notice Buys a lot for the caller.
	function buy(uint256 id) external payable returns (Receipt memory) {
		return buyFor(id, msg.sender);
	}

	/// @notice Buys a lot for someone else.
	function buy(uint256 id, address buyer) external payable returns (Receipt memory) {
		return buyFor(id, buyer);
	}

	function buyFor(uint256 id, address buyer) private returns (Receipt memory receipt) {
		Lot memory lot = lots[id];
		if (lot.closesAt < block.timestamp) revert LotClosed(id, lot.closesAt);
		if (lot.price.amount != msg.value) revert WrongPrice(lot.price, Price(address(0), msg.value));
		receipt = Receipt(lot, buyer, Phase.Funded);
		receipts[id] = receipt;
		emit LotSettled(id, buyer);
	}

	/// @notice Fills several orders in one transaction.
	function fill(Order[] calldata orders) external payable returns (uint256 filled) {
		for (uint256 i; i < orders.length; ++i) if (orders[i].expiry >= block.timestamp) ++filled;
	}

	/// @notice Reads several lots at once.
	function getLots(uint256[] calldata ids) external view returns (Lot[] memory found) {
		found = new Lot[](ids.length);
		for (uint256 i; i < ids.length; ++i) found[i] = lots[ids[i]];
	}

	/// @notice Receipt for a settled lot.
	/// @dev Reverts nowhere, so an unknown id returns an empty receipt.
	function receiptOf(uint256 id) external view returns (Receipt memory) {
		return receipts[id];
	}

	receive() external payable {}
}
