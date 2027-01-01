// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {ERC20Votes} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Votes.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @notice Voting points that the owner hands out
contract Points is ERC20, ERC20Permit, ERC20Votes, Ownable {
    error DailyLimit(uint256 requested, uint256 left);

    mapping(uint256 day => uint256 amount) public handedOut;
    uint256 public immutable dailyLimit;

    constructor(uint256 limit) ERC20("Points", "PT") ERC20Permit("Points") Ownable(msg.sender) {
        dailyLimit = limit;
    }

    /// @notice Gives points to one account
    function give(address to, uint256 amount) external onlyOwner {
        uint256 day = block.timestamp / 1 days;
        uint256 left = dailyLimit - handedOut[day];
        if (amount > left) revert DailyLimit(amount, left);
        handedOut[day] += amount;
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override(ERC20, ERC20Votes) {
        super._update(from, to, value);
    }

    function nonces(address owner) public view override(ERC20Permit, Nonces) returns (uint256) {
        return super.nonces(owner);
    }
}
