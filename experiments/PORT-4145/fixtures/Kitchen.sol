// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Broad opcode coverage plus the adverse shapes: loops, recursion, dynamic data,
/// transient storage, panics, out-of-gas, and cross-contract calls (unsupported).
contract Kitchen {
	uint256[] public list;
	mapping(bytes32 => bytes) blobs;
	uint256 slot;
	bytes32 transient tmp;

	event Blob(bytes32 indexed id, bytes data);

	function arith(uint256 a, uint256 b, uint256 m) external pure returns (uint256[14] memory r) {
		unchecked {
			r[0] = a + b;
			r[1] = a - b;
			r[2] = a * b;
			r[3] = b == 0 ? 0 : a / b;
			r[4] = b == 0 ? 0 : a % b;
			r[5] = m == 0 ? 0 : addmod(a, b, m);
			r[6] = m == 0 ? 0 : mulmod(a, b, m);
			r[7] = a ** (b & 0xff);
			r[8] = a << (b & 0x1ff);
			r[9] = a >> (b & 0x1ff);
			r[10] = uint256(int256(a) >> (b & 0x1ff));
			r[11] = (a & b) | (a ^ m);
			r[12] = ~a;
			r[13] = uint8(bytes32(a)[b & 31]);
		}
	}

	function signed(int256 a, int256 b) external pure returns (int256 q, int256 r, bool lt, bool gt, int64 n) {
		unchecked {
			q = b == 0 ? int256(0) : a / b;
			r = b == 0 ? int256(0) : a % b;
			lt = a < b;
			gt = a > b;
			n = int64(a);
		}
	}

	function checked(uint256 a, uint256 b) external pure returns (uint256) {
		return (a + b) * a - b;
	}

	function sum(uint256 n) external pure returns (uint256 s) {
		for (uint256 i = 0; i < n; i++) s += i * i;
	}

	function fib(uint256 n) public pure returns (uint256) {
		return n < 2 ? n : fib(n - 1) + fib(n - 2);
	}

	function push(uint256 v) external returns (uint256) {
		list.push(v);
		return list.length;
	}

	function pop() external {
		list.pop();
	}

	function put(bytes calldata data) external returns (bytes32 id) {
		id = keccak256(data);
		blobs[id] = data;
		emit Blob(id, data);
	}

	function get(bytes32 id) external view returns (bytes memory) {
		return blobs[id];
	}

	function reverse(string calldata s) external pure returns (string memory) {
		bytes memory b = bytes(s);
		bytes memory o = new bytes(b.length);
		for (uint256 i = 0; i < b.length; i++) o[b.length - 1 - i] = b[i];
		return string(o);
	}

	function toggle(uint256 a, uint256 b, uint256 c) external returns (uint256) {
		slot = a;
		slot = b;
		slot = c;
		return slot;
	}

	function transientRoundTrip(bytes32 v) external returns (bytes32 before, bytes32 afterwards) {
		before = tmp;
		tmp = v;
		afterwards = tmp;
	}

	function env() external payable returns (address, address, uint256, uint256, uint256, bytes4, uint256) {
		return (address(this), msg.sender, msg.value, block.timestamp, block.number, msg.sig, block.chainid);
	}

	function writeThenRevert(uint256 v) external {
		slot = v;
		list.push(v);
		revert("nope");
	}

	function burn() external {
		slot++;
		while (true) slot++;
	}

	function boom() external pure {
		assembly {
			invalid()
		}
	}

	function callOut(address to) external returns (bool ok) {
		slot = 7;
		(ok, ) = to.call("");
	}
}
