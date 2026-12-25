// Writes the measured project: contracts an application team would write, on the real OpenZeppelin and Chainlink packages.
// Usage: node fixture.mjs <empty output directory> <node_modules with @openzeppelin/contracts and @chainlink/contracts>

import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [out, packages] = process.argv.slice(2)
if (!out || !packages || (existsSync(out) && readdirSync(out).length > 0)) {
	console.error('usage: node fixture.mjs <empty output directory> <node_modules>')
	process.exit(2)
}

const oz = '@openzeppelin/contracts'
/** Each template is one contract. `$` is replaced by the copy's number. */
const templates = {
	Token: `import {ERC20} from "${oz}/token/ERC20/ERC20.sol";
import {ERC20Permit} from "${oz}/token/ERC20/extensions/ERC20Permit.sol";
import {Ownable} from "${oz}/access/Ownable.sol";
import {Fees$} from "./lib/Fees$.sol";

contract Token$ is ERC20, ERC20Permit, Ownable {
    constructor() ERC20("Token$", "T$") ERC20Permit("Token$") Ownable(msg.sender) {}
    function mint(address to, uint256 amount) external onlyOwner { _mint(to, amount - Fees$.fee(amount)); }
}`,
	Badge: `import {ERC721} from "${oz}/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "${oz}/token/ERC721/extensions/ERC721URIStorage.sol";
import {AccessControl} from "${oz}/access/AccessControl.sol";

contract Badge$ is ERC721URIStorage, AccessControl {
    constructor() ERC721("Badge$", "B$") { _grantRole(DEFAULT_ADMIN_ROLE, msg.sender); }
    function supportsInterface(bytes4 id) public view override(ERC721URIStorage, AccessControl) returns (bool) {
        return super.supportsInterface(id);
    }
}`,
	Vault: `import {ERC4626} from "${oz}/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "${oz}/token/ERC20/ERC20.sol";
import {IERC20} from "${oz}/token/ERC20/IERC20.sol";
import {ReentrancyGuard} from "${oz}/utils/ReentrancyGuard.sol";
import {Token$} from "./Token$.sol";

contract Vault$ is ERC4626, ReentrancyGuard {
    constructor(Token$ asset_) ERC4626(IERC20(address(asset_))) ERC20("Vault$", "V$") {}
}`,
	Council: `import {Governor} from "${oz}/governance/Governor.sol";
import {GovernorCountingSimple} from "${oz}/governance/extensions/GovernorCountingSimple.sol";
import {GovernorVotes} from "${oz}/governance/extensions/GovernorVotes.sol";
import {IVotes} from "${oz}/governance/utils/IVotes.sol";

contract Council$ is Governor, GovernorCountingSimple, GovernorVotes {
    constructor(IVotes token) Governor("Council$") GovernorVotes(token) {}
    function votingDelay() public pure override returns (uint256) { return 1; }
    function votingPeriod() public pure override returns (uint256) { return 100; }
    function quorum(uint256) public pure override returns (uint256) { return $; }
}`,
	Feed: `import {AggregatorV3Interface} from "@chainlink/contracts/src/v0.8/shared/interfaces/AggregatorV3Interface.sol";
import {Ownable2Step, Ownable} from "${oz}/access/Ownable2Step.sol";
import {SafeCast} from "${oz}/utils/math/SafeCast.sol";

contract Feed$ is Ownable2Step {
    AggregatorV3Interface public source;
    constructor() Ownable(msg.sender) {}
    function price() external view returns (uint256 value) {
        (, int256 answer, , , ) = source.latestRoundData();
        value = SafeCast.toUint256(answer);
    }
}`,
}
const COPIES = 8

const write = (path, body) => {
	mkdirSync(dirname(join(out, path)), { recursive: true })
	writeFileSync(join(out, path), `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n\n${body}\n`)
}
const entries = []
for (let copy = 1; copy <= COPIES; copy++) {
	for (const [name, body] of Object.entries(templates)) {
		entries.push(`src/${name}${copy}.sol`)
		write(`src/${name}${copy}.sol`, body.replaceAll('$', copy))
	}
	write(
		`src/lib/Fees${copy}.sol`,
		`library Fees${copy} {\n    function fee(uint256 amount) internal pure returns (uint256) { return amount / ${copy}00; }\n}`,
	)
}
for (const name of [oz, '@chainlink/contracts']) {
	cpSync(join(packages, name), join(out, 'node_modules', name), { recursive: true })
}
writeFileSync(join(out, 'entries.txt'), entries.join('\n'))
console.log(JSON.stringify({ out, entries: entries.length }))
