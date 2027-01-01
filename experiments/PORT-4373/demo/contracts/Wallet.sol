// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

type CallId is bytes32;

interface IWallet {
    struct Call { address payable to; uint256 value; bytes data; }
    event Done(CallId indexed id, uint256 count) anonymous;
    error NotSigner(address got);
}

/// @title A wallet that runs signed batches
contract Wallet is EIP712, IWallet {
    address public immutable signer;
    mapping(CallId => bool) public done;

    constructor(address signer_) payable EIP712("Wallet", "1") {
        signer = signer_;
    }

    /// @notice Runs every call, or none
    /// @dev The batch hash is not replay safe across chains in this demo.
    function run(Call[] calldata calls, bytes calldata signature) external payable returns (bytes[] memory results) {
        CallId id = CallId.wrap(_hashTypedDataV4(keccak256(abi.encode(calls))));
        address got = ECDSA.recover(CallId.unwrap(id), signature);
        if (got != signer) revert NotSigner(got);
        done[id] = true;
        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            results[i] = Address.functionCallWithValue(calls[i].to, calls[i].data, calls[i].value);
        }
        emit Done(id, calls.length);
    }

    receive() external payable {}
}
