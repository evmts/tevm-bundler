// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IToken {
    event Moved(address indexed to);
}

enum Side {
    Buy,
    Sell
}

error Refused(Side side);

/// Every rule that makes a library's ABI differ from a contract's.
library Orders {
    enum Status {
        Open,
        Filled
    }

    struct Order {
        IToken token;
        Status status;
        uint256[] fills;
    }

    event Placed(Status status, IToken token);
    error Late(Status status);

    uint256 public constant LIMIT = 10;
    IToken public constant NONE = IToken(address(0));

    // In the ABI, with contract and enum types spelled by name.
    function describe(Order memory order, Side side, Status[2][] memory past) public pure returns (Status, IToken) {
        if (side == Side.Sell && past.length > LIMIT) revert Late(order.status);
        return (order.status, order.token);
    }

    // Not in the ABI, but what it emits and reverts with is.
    function place(Order memory order) external {
        emit IToken.Moved(address(order.token));
        emit Placed(order.status, order.token);
    }

    // Not in the ABI, because it takes storage references.
    function count(mapping(address => uint256) storage counts, Order storage order) external view returns (uint256) {
        if (order.fills.length == 0) revert Refused(Side.Buy);
        return counts[address(order.token)];
    }
}

contract Desk {
    using Orders for *;

    function status(Orders.Status next, IToken token) external {
        emit Orders.Placed(next, token);
        revert Orders.Late(next);
    }
}

abstract contract Sealed {
    constructor(uint256 supply) {}

    receive() external payable {}

    fallback(bytes calldata) external returns (bytes memory) {}
}
