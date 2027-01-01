// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ledger} from "./Ledger.sol";
import {ILedger as Book} from "./ILedger.sol";
import {Fees} from "./lib/Fees.sol";

contract Shop is Ledger {
    using Fees for uint256;

    struct Order {
        address buyer;
        uint256 price;
        Fees.Schedule fee;
    }

    Order[] public orders;
    Book public mirror;

    event OrderPlaced(uint256 indexed id, address indexed buyer, uint256 price);

    constructor(Book mirror_) {
        mirror = mirror_;
    }

    function placeOrder(uint256 price, Fees.Schedule calldata fee) external returns (uint256 id) {
        id = orders.length;
        orders.push(Order({buyer: msg.sender, price: price, fee: fee}));
        statuses[id] = Status.Open;
        emit OrderPlaced(id, msg.sender, price);
    }

    function settle(uint256 id) external onlyOwner {
        Order storage order = orders[id];
        uint256 fee = order.price.cut(order.fee);
        credit(order.fee.collector, fee);
        credit(owner, order.price.rest(fee));
        mirror.credit(order.buyer, order.price);
        statuses[id] = Status.Settled;
    }

    function getOrder(uint256 id) external view returns (Order memory) {
        return orders[id];
    }

    function credit(address account, uint256 amount) public override {
        super.credit(account, amount);
    }
}
