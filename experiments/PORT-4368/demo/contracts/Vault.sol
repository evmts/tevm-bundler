// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title Yield vault
/// @notice Accepts one asset and routes it to strategies
contract Vault is ERC4626, AccessControl, Pausable {
    bytes32 public constant KEEPER_ROLE = keccak256("KEEPER_ROLE");

    struct Strategy {
        address target;
        uint96 weight;
        bool active;
    }

    mapping(address strategy => Strategy) public strategies;
    uint256 public totalAllocated;

    event StrategyAdded(address indexed target, uint96 weight);
    event Harvested(address indexed target, uint256 profit, uint256 loss);

    error StrategyInactive(address target);

    constructor(IERC20 asset_) ERC20("Vault Share", "vSHARE") ERC4626(asset_) {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    /// @notice Registers a strategy
    /// @param target Contract that receives the funds
    /// @param weight Allocation weight in basis points
    function addStrategy(address target, uint96 weight) external onlyRole(DEFAULT_ADMIN_ROLE) {
        strategies[target] = Strategy({target: target, weight: weight, active: true});
        emit StrategyAdded(target, weight);
    }

    /// @notice Realises profit or loss for one strategy
    function harvest(address target, uint256 profit, uint256 loss) external onlyRole(KEEPER_ROLE) whenNotPaused {
        if (!strategies[target].active) revert StrategyInactive(target);
        totalAllocated = totalAllocated + profit - loss;
        emit Harvested(target, profit, loss);
    }

    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }
}
