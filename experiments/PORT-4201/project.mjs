import fs from 'node:fs'
import path from 'node:path'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n'

/** Shared code that every entry imports, which is where an edit fans out. */
const shared = {
	'shared/Types.sol': `${header}
struct Position { address owner; uint128 size; uint64 opened; }
enum Phase { Setup, Live, Closed }
uint256 constant MAX_BATCH = 16;
error Closed(Phase phase);
error Unrelated(uint256 code);
`,
	'shared/MathLib.sol': `${header}
import {Closed, Phase} from "./Types.sol";
library MathLib {
    error Overflow(uint256 a, uint256 b);
    function add(uint256 a, uint256 b) internal pure returns (uint256) {
        if (a > type(uint256).max - b) revert Overflow(a, b);
        return a + b;
    }
    function half(uint256 a) internal pure returns (uint256) { return a / 2; }
    function mean(uint256 a, uint256 b) internal pure returns (uint256) { return half(a) + half(b); }
    function requireLive(Phase phase) internal pure {
        if (phase == Phase.Closed) revert Closed(phase);
    }
}
`,
	'shared/Base.sol': `${header}
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Position, Phase, MAX_BATCH} from "./Types.sol";
import {MathLib} from "./MathLib.sol";
/// @notice Shared bookkeeping
abstract contract Base is Ownable {
    using MathLib for uint256;
    event PhaseChanged(Phase indexed from, Phase indexed to);
    Phase public phase;
    mapping(address => Position) internal positions;
    uint256 internal total;
    constructor() Ownable(msg.sender) {}
    /// @notice Moves to the next phase
    function advance() public onlyOwner {
        Phase previous = phase;
        phase = Phase(uint8(phase) + 1);
        emit PhaseChanged(previous, phase);
    }
    function _record(address who, uint128 size) internal {
        positions[who] = Position(who, size, uint64(block.timestamp));
        total = total.add(size);
    }
    function average(uint256 a, uint256 b) public pure returns (uint256) { return MathLib.mean(a, b); }
    function positionOf(address who) external view returns (Position memory) { return positions[who]; }
}
`,
}

/** OpenZeppelin mixins for the generated entries. The package is a benchmark input and is not part of this patch. */
const mixins = [
	[
		'token/ERC20/extensions/ERC20Permit.sol',
		'ERC20Permit',
		(n) => `ERC20("${n}", "T") ERC20Permit("${n}")`,
		'function mint(address to, uint128 v) external onlyOwner { _record(to, v); _mint(to, v); }',
	],
	[
		'token/ERC20/ERC20.sol',
		'ERC20',
		(n) => `ERC20("${n}", "T")`,
		'function burn(uint128 v) external { _burn(msg.sender, v); }',
	],
	[
		'token/ERC721/ERC721.sol',
		'ERC721',
		(n) => `ERC721("${n}", "N")`,
		'function mint(uint256 id) external { _record(msg.sender, 1); _safeMint(msg.sender, id); }',
	],
	[
		'token/ERC1155/ERC1155.sol',
		'ERC1155',
		() => 'ERC1155("ipfs://x")',
		'function mint(uint256 id, uint128 v) external { _record(msg.sender, v); _mint(msg.sender, id, v, ""); }',
	],
	['utils/Pausable.sol', 'Pausable', () => '', 'function stop() external onlyOwner { _pause(); }'],
	[
		'utils/ReentrancyGuard.sol',
		'ReentrancyGuard',
		() => '',
		'function enter(uint128 v) external nonReentrant { _record(msg.sender, v); }',
	],
]

/**
 * Writes a project with `count` entry contracts and returns it. Never overwrites an existing directory.
 * @param {string} cwd @param {string} openzeppelin Directory of the `@openzeppelin/contracts` package @param {number} count
 */
export const createProject = (cwd, openzeppelin, count) => {
	fs.mkdirSync(cwd, { recursive: false })
	fs.cpSync(openzeppelin, path.join(cwd, 'node_modules/@openzeppelin/contracts'), {
		recursive: true,
		filter: (p) => !p.includes('/build'),
	})
	for (const [file, code] of Object.entries(shared)) {
		fs.mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true })
		fs.writeFileSync(path.join(cwd, file), code)
	}
	fs.mkdirSync(path.join(cwd, 'app'))
	const entries = []
	for (let i = 0; i < count; i++) {
		const [file, parentName, init, extra] = mixins[i % mixins.length]
		const name = `App${i}`
		const code = `${header}
import {${parentName}${parentName === 'ERC20Permit' ? ', ERC20' : ''}} from "@openzeppelin/contracts/${file}";
import {Base} from "../shared/Base.sol";
import {MathLib} from "../shared/MathLib.sol";
/// @notice Entry number ${i}
contract ${name} is Base, ${parentName} {
    uint256 public limit = ${i + 1};
    constructor() ${init(name)} {}
    /// @notice Checks the phase and returns the scaled limit
    function scaled(uint256 by) external view returns (uint256) { MathLib.requireLive(phase); return limit * by; }
    ${extra}
}
`
		const entry = path.join(cwd, 'app', `${name}.sol`)
		fs.writeFileSync(entry, code)
		entries.push(entry)
	}
	return { cwd, entries, remappings: {}, libs: [path.join(cwd, 'lib')] }
}

/**
 * Edits a developer makes. Each one maps a file to its new text. `abi` says whether any module should change.
 * @type {{ name: string, abi: boolean, file: string, edit: (code: string) => string }[]}
 */
export const edits = [
	{
		name: 'comment in shared file',
		abi: false,
		file: 'shared/MathLib.sol',
		edit: (c) => c.replace('library MathLib {', 'library MathLib {\n    // rounding is toward zero'),
	},
	{
		name: 'body edit in shared library',
		abi: false,
		file: 'shared/MathLib.sol',
		edit: (c) => c.replace('return half(a) + half(b);', 'return half(a) + half(b) + (a % 2 + b % 2) / 2;'),
	},
	{
		name: 'body edit that adds an internal call',
		abi: false,
		file: 'shared/Base.sol',
		edit: (c) =>
			c.replace('phase = Phase(uint8(phase) + 1);', 'phase = Phase(uint8(phase) + 1); total = MathLib.half(total);'),
	},
	{
		name: 'new declaration nobody uses',
		abi: false,
		file: 'shared/Types.sol',
		edit: (c) => `${c}error Later(address who);\n`,
	},
	{
		name: 'body edit in one entry',
		abi: false,
		file: 'app/App1.sol',
		edit: (c) => c.replace('return limit * by;', 'return limit * by + 1;'),
	},
	{
		name: 'body edit that reverts with a new error',
		abi: true,
		file: 'shared/MathLib.sol',
		edit: (c) =>
			c
				.replace('import {Closed, Phase}', 'import {Closed, Phase, Unrelated}')
				.replace('revert Closed(phase);', 'revert Unrelated(1);'),
	},
	{
		name: 'renamed struct field',
		abi: true,
		file: 'shared/Types.sol',
		edit: (c) => c.replace('uint64 opened', 'uint64 openedAt'),
	},
	{
		name: 'documentation of a public function',
		abi: true,
		file: 'shared/Base.sol',
		edit: (c) => c.replace('Moves to the next phase', 'Advances the phase'),
	},
	{
		name: 'new public function in one entry',
		abi: true,
		file: 'app/App2.sol',
		edit: (c) => c.replace(/}\s*$/, '    function extra() external pure returns (uint8) { return 7; }\n}\n'),
	},
]
