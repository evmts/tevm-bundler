// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Minimal fungible token used by the parity suite and the benchmark.
contract Token {
	mapping(address => uint256) public balanceOf;
	mapping(address => mapping(address => uint256)) public allowance;
	uint256 public totalSupply;

	error Insufficient(uint256 have, uint256 want);

	event Transfer(address indexed from, address indexed to, uint256 amount);

	function mint(address to, uint256 amount) external {
		totalSupply += amount;
		balanceOf[to] += amount;
		emit Transfer(address(0), to, amount);
	}

	function approve(address spender, uint256 amount) external returns (bool) {
		allowance[msg.sender][spender] = amount;
		return true;
	}

	function transfer(address to, uint256 amount) external returns (bool) {
		_move(msg.sender, to, amount);
		return true;
	}

	function transferFrom(address from, address to, uint256 amount) external returns (bool) {
		uint256 allowed = allowance[from][msg.sender];
		if (allowed < amount) revert Insufficient(allowed, amount);
		allowance[from][msg.sender] = allowed - amount;
		_move(from, to, amount);
		return true;
	}

	function _move(address from, address to, uint256 amount) internal {
		uint256 have = balanceOf[from];
		if (have < amount) revert Insufficient(have, amount);
		balanceOf[from] = have - amount;
		balanceOf[to] += amount;
		emit Transfer(from, to, amount);
	}
}
