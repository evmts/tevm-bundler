// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IVault} from "./interfaces/IVault.sol";
import "./libraries/Amounts.sol";
import * as Units from "./libraries/Amounts.sol";

abstract contract Guarded {
    error Locked();

    bool private locked;

    modifier guarded() virtual {
        if (locked) revert Locked();
        _;
    }

    /// @notice Runs before each issue.
    function beforeIssue(uint256 amount) public virtual guarded {}

    function _limit() internal view virtual returns (uint256) {
        return 100;
    }
}

/// @title Vault
/// @notice Issues shares, and has
///   an indented line in its notice.
contract Vault is Guarded, IVault {
    using Amounts for *;

    uint256 internal constant SLOTS = 2 ** 2;

    /// @notice Total per owner.
    mapping(address owner => mapping(uint256 slot => Amount total)) public totals;
    Units.Amounts.Rounding[SLOTS] public rounding;
    Position[] private all;

    /// @param limit first limit
    constructor(uint256 limit) payable {
        require(limit > 0, TooLittle(msg.sender, limit));
    }

    /// @inheritdoc IVault
    function issue(address to, uint256 amount) external payable override guarded returns (uint256) {
        beforeIssue(amount);
        Amount total = int256(amount).toAmount() + amount.toAmount(Amounts.Rounding.Down);
        if (total.unwrap() > _limit()) revert TooLittle({caller: to, owned: amount});
        Position memory position = Position(to, [uint128(1), 2], Status.Open);
        all.push(position);
        emit Issued(to, position);
        return total.unwrap();
    }

    /// @notice One position.
    function issue(uint256 id) external view returns (Position memory) {
        return all[id];
    }

    function positions(uint256 id) external view returns (address owner, Status status) {
        return (all[id].owner, all[id].status);
    }

    function beforeIssue(uint256 amount) public override {
        super.beforeIssue(amount);
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        return input;
    }

    receive() external payable {}
}

interface IEmpty {}
