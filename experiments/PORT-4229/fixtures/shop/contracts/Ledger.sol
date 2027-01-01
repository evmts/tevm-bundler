// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./ILedger.sol";

abstract contract Owned {
    address public owner;

    error NotOwner(address caller);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        _;
    }

    constructor() {
        owner = msg.sender;
    }
}

contract Ledger is ILedger, Owned {
    mapping(address => uint256) private balances;
    mapping(uint256 => Status) internal statuses;

    function credit(address account, uint256 amount) public virtual onlyOwner {
        balances[account] += amount;
        emit Credited(account, amount);
    }

    function balanceOf(address account) public view returns (uint256) {
        return balances[account];
    }

    function statusOf(uint256 orderId) external view returns (Status) {
        return statuses[orderId];
    }
}
