// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import "@units/Fixed.sol";

/// @notice Harbor credit with a capped supply
contract HarborCredit is ERC20, ERC20Permit, Ownable {
    using Fixed for uint256;

    uint256 public immutable cap;

    error CapExceeded(uint256 requested, uint256 available);

    constructor(address owner_, uint256 cap_) ERC20("Harbor Credit", "HBR") ERC20Permit("Harbor Credit") Ownable(owner_) {
        cap = cap_;
    }

    /// @notice Mints whole credits to `to`
    function mintWhole(address to, uint256 whole) external onlyOwner {
        uint256 raw = whole.toRaw(decimals());
        uint256 room = cap - totalSupply();
        if (raw > room) revert CapExceeded(raw, room);
        _mint(to, raw);
    }
}
