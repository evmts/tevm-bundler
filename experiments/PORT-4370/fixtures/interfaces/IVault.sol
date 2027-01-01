// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Holds shares of one asset.
interface IVault {
    enum Status { Open, Paused, Closed }

    struct Position {
        address owner;
        uint128[2] amounts;
        Status status;
    }

    /// @notice The caller owns too little.
    /// @param owned what the caller owns
    error TooLittle(address caller, uint256 owned);

    /// @notice Shares were issued.
    event Issued(address indexed to, Position position);

    /// @notice Issues shares
    /// for an amount of the asset.
    /// @return shares number of shares
    function issue(address to, uint256 amount) external payable returns (uint256 shares);

    /** @notice Position by number. */
    function positions(uint256 id) external view returns (address owner, Status status);
}
