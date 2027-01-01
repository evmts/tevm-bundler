// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

error Small(uint8 value);
error Wide(uint256 value);
error Signed(int256 value);
error Text(string value);
error Raw(bytes value);
error Shared(address who);
event Seen(uint256 indexed value);

struct Point { int64 x; int64 y; }

type Meters is uint32;

using {norm} for Point global;
using {plus as +} for Meters global;
function norm(Point memory p) pure returns (int64) { if (p.x < 0) revert Signed(p.x); return p.x + p.y; }
function plus(Meters a, Meters b) pure returns (Meters) {
    if (Meters.unwrap(b) == 0) revert Small(0);
    return Meters.wrap(Meters.unwrap(a) + Meters.unwrap(b));
}

library Check {
    function test(uint8 v) internal pure { if (v == 0) revert Small(v); }
    function test(int256 v) internal pure { if (v == 0) revert Signed(v); }
    function test(string memory v) internal pure { if (bytes(v).length == 0) revert Text(v); }
    function wide(uint256 v) internal pure { revert Wide(v); }
}

abstract contract Hooked {
    modifier watched(uint256 v) { hook(v); _; }
    function hook(uint256 v) internal virtual { emit Seen(v); }
    function unused() internal pure { revert Raw("never"); }
}

contract Literal is Hooked {
    using Check for *;
    function one() external pure { Check.test(int256(-1)); }
    function two() external pure { uint8(3).test(); }
    function three() external watched(1) {}
}

contract Pointer is Hooked {
    function hook(uint256 v) internal override { function(uint256) internal pure f = Check.wide; f(v); }
    function go() external watched(2) { Check.test("text"); }
}

contract Operators {
    function sum(Meters a, Meters b) external pure returns (Meters) { return a + b; }
    function size(Point calldata p) external pure returns (int64) { return p.norm(); }
}

contract Parent {
    constructor(uint256 v) { if (v == 0) revert Shared(msg.sender); }
    function act() public virtual { revert Wide(1); }
}

contract Child is Parent(1) {
    function act() public override { if (msg.sender == address(this)) super.act(); }
}

contract Quiet is Parent(1) {
    function act() public override {}
}
