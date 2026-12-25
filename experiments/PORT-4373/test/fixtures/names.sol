// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.9.0;

import "./types.sol" as Types;
import {I as Port, L, P2 as Pair, E} from "./types.sol";
import * as Reach from "./reach.sol";

/// Closes a comment */ and keeps a "quote", a \ and é — 漢字
contract Contract {
    /// Text with */ inside
    function odd(Types.S storage) internal {}

    /// Uses `$` and ${braces}
    function $price$(uint256 $_) external pure returns (uint256 $) { $ = $_; }
}

contract arguments is Contract {
    function kind(E e, Port p, Pair calldata pair) external pure returns (Types.T) {}
}

contract createContract {
    event Blind(bytes32 indexed, L.LE e) anonymous;
}

contract artifacts {
    function run() external { L.intl(2); }
}

contract _artifacts {
    function __proto__(uint256 __proto__) external {}
}

library __proto__ {
    function toString(uint256 constructor_) public pure returns (string memory) {}
}
