// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ILedger {
    enum Status {
        None,
        Open,
        Settled
    }

    event Credited(address indexed account, uint256 amount);

    function credit(address account, uint256 amount) external;

    function balanceOf(address account) external view returns (uint256);

    function statusOf(uint256 orderId) external view returns (Status);
}
