// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Fees} from "./Fees.sol";
import "./Owned.sol";

/// @notice Holds balances minus a fee
contract Vault is Owned {
    uint256 public total;
    mapping(address => uint256) public balances;
    uint256 public immutable cap;

    constructor(uint256 _cap) {
        cap = _cap;
    }

    function deposit(uint256 amount) external returns (uint256) {
        require(total + amount <= cap, "cap");
        uint256 credited = amount - Fees.take(amount);
        balances[msg.sender] += credited;
        total += credited;
        return credited;
    }
}
