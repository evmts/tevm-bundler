// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20, IERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Berth vault: holds one asset and charges a flat exit fee
contract BerthVault is ERC4626, ReentrancyGuard {
    uint16 public immutable exitFeeBps;

    constructor(IERC20 asset_, uint16 fee) ERC20("Berth Share", "BRTH") ERC4626(asset_) {
        require(fee <= 500, "fee");
        exitFeeBps = fee;
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 gross = super.previewRedeem(shares);
        return gross - (gross * exitFeeBps) / 10_000;
    }

    /// @notice Redeems the caller's whole balance
    function leave() external nonReentrant returns (uint256 assets) {
        assets = redeem(balanceOf(msg.sender), msg.sender, msg.sender);
    }
}
