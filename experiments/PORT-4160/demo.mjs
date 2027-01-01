// Writes a small original project with three config mistakes, then shows each design on it.
// The project is generated because its config is deliberately invalid and would fail the linter.
// Usage: node demo.mjs [empty-dir]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n\n'
const files = {
	// A missing comma, a misspelled option, and below, a misspelled target.
	'tevm.config.json': '{\n\t"cacheDir": ".tevm"\n\t"remapings": {}\n}\n',
	'remappings.txt': '@acme/tokens/=lib/acme-tokns/contracts/\n',
	'src/Vault.sol': `${header}import {Coin} from "@acme/tokens/base/Coin.sol";

contract Vault {
	Coin public immutable coin;

	constructor(Coin coin_) {
		coin = coin_;
	}

	function shareOf(address who) external view returns (uint256) {
		return coin.scaled(coin.balance(who));
	}
}
`,
	'lib/acme-tokens/contracts/base/Coin.sol': `${header}import {FixedMath} from "fixedmath/FixedMath.sol";

contract Coin {
	mapping(address => uint256) public balance;

	function scaled(uint256 amount) external pure returns (uint256) {
		return FixedMath.half(amount);
	}
}
`,
	'lib/acme-tokens/lib/fixedmath/src/FixedMath.sol': `${header}library FixedMath {
	function half(uint256 x) internal pure returns (uint256) {
		return x / 2;
	}
}
`,
}

const dir = path.resolve(process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'port-4160-demo-')))
for (const [name, text] of Object.entries(files)) {
	fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
	fs.writeFileSync(path.join(dir, name), text)
}
const run = (script, ...args) =>
	execFileSync(process.execPath, [path.join(import.meta.dirname, script), dir, ...args], { stdio: 'inherit' })
run('doctor.mjs', 'src')
console.log('\n=== TypeScript import of src/Vault.sol through the production bundler and solc')
run('compile.mjs', 'src/Vault.sol')
