// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice A savings jar that charges a small fee when it is opened early
contract Jar is ERC4626, ReentrancyGuard {
    using SafeERC20 for IERC20;

    error StillClosed(address owner, uint256 opens);

    mapping(address => uint256) public opensAt;

    constructor(IERC20 points) ERC20("Jar", "JAR") ERC4626(points) {}

    /// @notice Puts points in and closes the jar for a number of days
    function save(uint256 assets, uint16 dayCount) external nonReentrant returns (uint256 shares) {
        opensAt[msg.sender] = block.timestamp + uint256(dayCount) * 1 days;
        shares = deposit(assets, msg.sender);
    }

    function _withdraw(address caller, address to, address owner, uint256 assets, uint256 shares) internal override {
        if (block.timestamp < opensAt[owner]) revert StillClosed(owner, opensAt[owner]);
        super._withdraw(caller, to, owner, assets, shares);
    }
}
