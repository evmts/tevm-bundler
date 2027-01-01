// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Errors and events that reach a contract's ABI through code rather than inheritance.
error Outside(uint256 code);
error Unreached();
event Noted(address who);

function free(uint256 a) pure returns (uint256) {
	if (a == 0) revert Outside(a);
	return a;
}

library Store {
	struct Small { uint64 v; }
	struct Large { uint256 v; }
	error TooSmall();
	error TooLarge(uint256 v);
	event Saved(uint256 v);

	// Same name and argument count: only the receiver type tells them apart.
	function put(Small storage s, uint64 v) internal { if (v == 0) revert TooSmall(); s.v = v; }
	function put(Large storage s, uint256 v) internal { require(v < 9, TooLarge(v)); s.v = v; emit Saved(v); }
	function viaPublic() public pure { revert Unreached(); }
	function never() internal pure { revert Unreached(); }
}

contract UsesSmall {
	using Store for Store.Small;
	Store.Small internal s;
	function set(uint64 v) external { s.put(v); }
}

contract UsesLarge {
	using Store for *;
	mapping(uint256 => Store.Large[]) internal s;
	function set(uint256 v) external { s[v][0].put(v); }
}

contract Base {
	uint256 internal start = free(1);
	modifier noted() { emit Noted(msg.sender); _; }
	function hook() internal virtual { revert Store.TooSmall(); }
	function run() external { hook(); }
}

contract Override is Base {
	function hook() internal override {}
	function extra() external noted {}
}

contract CallsSuper is Base {
	function hook() internal override { super.hook(); }
}

contract DelegateOnly {
	function go() external pure { Store.viaPublic(); }
}
