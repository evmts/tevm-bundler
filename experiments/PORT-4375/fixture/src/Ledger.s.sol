// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.9.0;

import * as Units from "../lib/units/Fixed.sol";
/* import "./NotReal.sol"; */
// import "./AlsoNotReal.sol";

struct Slot {
    uint64 from;
    uint64 until;
    address[2] pilots;
}

struct Manifest {
    bytes32 id;
    Slot[] slots;
    mapping(address => bool) seen;
}

interface IHarbor {
    error NotBerthed(address who, Slot slot);
    event Berthed(address indexed who, Slot slot, bytes32 indexed manifest) anonymous;

    /// @notice Books a slot. Returns "ok" \ and the */ index
    function book(Slot calldata slot, Slot[][3] memory plan) external payable returns (bool ok, uint256 index);
    function book(bytes32 id) external;
}

// `class` and `artifacts` are legal contract names that generated modules must rename or drop.
contract class {
    fallback() external payable {}
    receive() external payable {}
}

contract artifacts {
    string public constant note = 'import "./NotReal.sol";';
}

/// @notice Tide ledger
/// é, 漢字 and 🚢 survive
contract TideLedger {
    mapping(address => mapping(uint256 => Slot)) public slots;
    event Logged(address indexed who, uint256 value);
    event Logged(address indexed who, bytes value);

    constructor() payable {}

    function log(uint256 v) external returns (function(uint256) external cb) {
        emit Logged(msg.sender, Units.Fixed.toRaw(v, 6));
        cb = this.sink;
    }

    function sink(uint256) external pure {}

    /// @notice Creates a child, so this bytecode embeds another contract's bytecode
    function spawn() external returns (address) {
        return address(new class());
    }
}
