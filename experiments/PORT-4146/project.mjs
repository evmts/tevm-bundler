/** Writes the benchmark project: 12 entries over a shared base and OpenZeppelin, half of them deployable `.s.sol`. */
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const HEADER = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n'
const OZ = '@openzeppelin/contracts'
const imports = (...paths) => paths.map((item) => `import "${OZ}/${item}.sol";\n`).join('')

export const baseSource = (fee) => `${HEADER}
abstract contract AppBase {
	uint256 public constant FEE_BPS = ${fee};

	function feeOn(uint256 amount) public pure returns (uint256) {
		return (amount * FEE_BPS) / 10_000;
	}
}
`

const bodies = {
	Token: [imports('token/ERC20/ERC20'), 'ERC20("Token", "TKN")', 'ERC20, AppBase'],
	Capped: [
		imports('token/ERC20/extensions/ERC20Capped'),
		'ERC20("Capped", "CAP") ERC20Capped(1e24)',
		'ERC20Capped, AppBase',
	],
	Permit: [
		imports('token/ERC20/extensions/ERC20Permit'),
		'ERC20("Permit", "PRM") ERC20Permit("Permit")',
		'ERC20Permit, AppBase',
	],
	Badge: [imports('token/ERC721/ERC721'), 'ERC721("Badge", "BDG")', 'ERC721, AppBase'],
	Items: [imports('token/ERC1155/ERC1155'), 'ERC1155("ipfs://items")', 'ERC1155, AppBase'],
	Vault: [
		imports('token/ERC20/extensions/ERC4626'),
		'ERC20("Vault", "VLT") ERC4626(IERC20(address(1)))',
		'ERC4626, AppBase',
	],
	Owned: [imports('access/Ownable2Step'), 'Ownable(msg.sender)', 'Ownable2Step, AppBase'],
	Roles: [imports('access/AccessControl'), '', 'AccessControl, AppBase'],
	Guarded: [imports('utils/ReentrancyGuard', 'utils/Pausable'), '', 'ReentrancyGuard, Pausable, AppBase'],
	Timelock: [
		imports('governance/TimelockController'),
		'TimelockController(1 days, new address[](0), new address[](0), msg.sender)',
		'TimelockController, AppBase',
	],
	Signer: [imports('utils/cryptography/EIP712'), 'EIP712("Signer", "1")', 'EIP712, AppBase'],
	Batch: [imports('utils/Multicall'), '', 'Multicall, AppBase'],
}

export const entries = Object.keys(bodies).map((name, index) => `contracts/${name}${index % 2 === 0 ? '.s' : ''}.sol`)

export const writeBase = (root, fee) => writeFileSync(path.join(root, 'contracts/AppBase.sol'), baseSource(fee))

export const writeProject = (root, openzeppelinDir) => {
	mkdirSync(path.join(root, 'contracts'), { recursive: true })
	cpSync(openzeppelinDir, path.join(root, 'node_modules', OZ), {
		recursive: true,
		filter: (source) => !path.extname(source) || /\.sol$|package\.json$/.test(source),
	})
	writeBase(root, 30)
	writeFileSync(path.join(root, 'entries.json'), JSON.stringify(entries))
	Object.entries(bodies).forEach(([name, [header, constructors, parents]], index) => {
		writeFileSync(
			path.join(root, entries[index]),
			`${HEADER}${header}import "./AppBase.sol";\n\ncontract ${name} is ${parents} {\n\tconstructor() ${constructors} {}\n}\n`,
		)
	})
}

/** Adverse case for the candidate: one cheap entry over many tiny files, where resolving is most of the work. */
export const writeWideProject = (root, count) => {
	mkdirSync(path.join(root, 'contracts'), { recursive: true })
	const children = (index) => [2 * index + 1, 2 * index + 2].filter((child) => child < count)
	for (let index = 0; index < count; index++) {
		writeFileSync(
			path.join(root, `contracts/M${index}.sol`),
			`${HEADER}${children(index)
				.map((child) => `import "./M${child}.sol";\n`)
				.join('')}interface I${index} { function f${index}() external; }\n`,
		)
	}
	writeFileSync(path.join(root, 'entries.json'), JSON.stringify(['contracts/M0.sol']))
}
