import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createProject } from '../lib/watchApp.js'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'

/** Contracts a dapp typically builds on OpenZeppelin, each importing a different slice of the library. */
const openzeppelin = {
	Coin: [
		'token/ERC20/extensions/ERC20Permit.sol',
		'contract Coin is ERC20Permit { constructor() ERC20("C", "C") ERC20Permit("C") {} BODY }',
	],
	Votes: [
		'token/ERC20/extensions/ERC20Votes.sol";\nimport "@openzeppelin/contracts/utils/cryptography/EIP712.sol',
		'contract Votes_ is ERC20Votes { constructor() ERC20("V", "V") EIP712("V", "1") {} BODY }',
	],
	Shares: [
		'token/ERC20/extensions/ERC4626.sol',
		'contract Shares is ERC4626 { constructor(IERC20 a) ERC20("S", "S") ERC4626(a) {} BODY }',
	],
	Capped: [
		'token/ERC20/extensions/ERC20Capped.sol',
		'contract Capped is ERC20Capped { constructor() ERC20("K", "K") ERC20Capped(9) {} BODY }',
	],
	Art: [
		'token/ERC721/extensions/ERC721Enumerable.sol',
		'contract Art is ERC721Enumerable { constructor() ERC721("A", "A") {} BODY }',
	],
	Royalty: [
		'token/ERC721/extensions/ERC721Royalty.sol',
		'contract Royalty is ERC721Royalty { constructor() ERC721("R", "R") {} BODY }',
	],
	Items: [
		'token/ERC1155/extensions/ERC1155Supply.sol',
		'contract Items is ERC1155Supply { constructor() ERC1155("") {} BODY }',
	],
	Roles: ['access/extensions/AccessControlEnumerable.sol', 'contract Roles is AccessControlEnumerable { BODY }'],
	Lock: [
		'governance/TimelockController.sol',
		'contract Lock is TimelockController { constructor(address[] memory a) TimelockController(1, a, a, address(0)) {} BODY }',
	],
	Vesting: [
		'finance/VestingWallet.sol',
		'contract Vesting is VestingWallet { constructor() VestingWallet(msg.sender, 0, 9) {} BODY }',
	],
	Access: [
		'access/manager/AccessManager.sol',
		'contract Access is AccessManager { constructor() AccessManager(msg.sender) {} BODY }',
	],
	Forward: [
		'metatx/ERC2771Forwarder.sol',
		'contract Forward is ERC2771Forwarder { constructor() ERC2771Forwarder("F") {} BODY }',
	],
}

const synthetic = (/** @type {number} */ entries, /** @type {number} */ layers, /** @type {boolean} */ shared) => {
	/** @type {Record<string, string>} */
	const files = {}
	const layer = (/** @type {string} */ prefix, /** @type {number} */ i) => `${prefix}Layer${i}`
	for (const prefix of shared ? ['Shared'] : Array.from({ length: entries }, (_, i) => `Own${i}`)) {
		for (let i = 0; i < layers; i++) {
			const parent = i > 0 ? layer(prefix, i - 1) : undefined
			files[`${layer(prefix, i)}.sol`] =
				`${parent ? `import "./${parent}.sol";\n` : ''}abstract contract ${layer(prefix, i)}${parent ? ` is ${parent}` : ''} {
	uint256 internal value${i};
	mapping(address => mapping(uint256 => uint256)) internal book${i};
	event Moved${i}(address indexed who, uint256 amount);
	function move${i}(uint256 amount) public virtual returns (uint256) {
		require(amount > ${i}, "small");
		book${i}[msg.sender][amount % 7] += amount * ${i + 1};
		value${i} = value${i} + amount / ${i + 2};
		emit Moved${i}(msg.sender, amount);
		return value${i};
	}
}
`
		}
	}
	for (let i = 0; i < entries; i++) {
		const base = layer(shared ? 'Shared' : `Own${i}`, layers - 1)
		files[`Entry${i}.s.sol`] =
			`import "./${base}.sol";\ncontract Entry${i} is ${base} { uint256 public constant ID = ${i}; function edit() external pure returns (uint256) { return 0; } }\n`
	}
	return files
}

/** @param {string} openzeppelinPath */
export const createWorkloads = (openzeppelinPath) => ({
	openzeppelin: {
		title: '12 contracts on OpenZeppelin 5.4.0',
		files: {
			'Common.sol': 'library Common { function tweak() internal pure returns (uint256) { return 0; } }\n',
			...Object.fromEntries(
				Object.entries(openzeppelin).map(([name, [path, body]]) => [
					`${name}.s.sol`,
					`import "@openzeppelin/contracts/${path}";\nimport "./Common.sol";\n${body?.replace('BODY', 'function edit() external pure returns (uint256) { return Common.tweak(); }')}\n`,
				]),
			),
		},
		dependency: openzeppelinPath,
		sharedFile: 'Common.sol',
		leafFile: 'Coin.s.sol',
		edit: (/** @type {string} */ source, /** @type {number} */ i) =>
			source.replace(/return (\d+);|return Common\.tweak\(\)( \+ \d+)?;/, (match) =>
				match.includes('Common') ? `return Common.tweak() + ${i};` : `return ${i};`,
			),
	},
	shared: {
		title: '60 contracts over one 20-layer base',
		files: synthetic(60, 20, true),
		sharedFile: 'SharedLayer0.sol',
		leafFile: 'Entry0.s.sol',
		edit: (/** @type {string} */ source, /** @type {number} */ i) =>
			source.replace(/amount \/ \d+;|return \d+;/, (match) =>
				match.startsWith('amount') ? `amount / ${i + 2};` : `return ${i};`,
			),
	},
	disjoint: {
		title: '12 contracts sharing nothing',
		files: synthetic(12, 5, false),
		sharedFile: 'Own0Layer0.sol',
		leafFile: 'Entry0.s.sol',
		edit: (/** @type {string} */ source, /** @type {number} */ i) =>
			source.replace(/amount \/ \d+;|return \d+;/, (match) =>
				match.startsWith('amount') ? `amount / ${i + 2};` : `return ${i};`,
			),
	},
	single: {
		title: '1 small contract',
		files: synthetic(1, 1, true),
		sharedFile: 'SharedLayer0.sol',
		leafFile: 'Entry0.s.sol',
		edit: (/** @type {string} */ source, /** @type {number} */ i) =>
			source.replace(/amount \/ \d+;|return \d+;/, (match) =>
				match.startsWith('amount') ? `amount / ${i + 2};` : `return ${i};`,
			),
	},
})

export const writeWorkload = async (/** @type {string} */ name, /** @type {any} */ { files, dependency }) => {
	const directory = await createProject(`bench-${name}`, '')
	await mkdir(join(directory, 'contracts'))
	for (const [file, source] of Object.entries(files))
		await writeFile(join(directory, 'contracts', file), header + source)
	if (dependency) await cp(dependency, join(directory, 'node_modules/@openzeppelin/contracts'), { recursive: true })
	const entries = Object.keys(files).filter((file) => file.endsWith('.s.sol'))
	await writeFile(
		join(directory, 'main.js'),
		`${entries.map((file, i) => `import * as m${i} from './contracts/${file}'`).join('\n')}
export const contracts = [${entries.map((_, i) => `m${i}`).join(', ')}]
export const update = () => module.hot?.check(true)\n`,
	)
	return directory
}
