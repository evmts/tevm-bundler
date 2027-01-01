import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const HEADER = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'

/** @param {string} root @param {Record<string, string>} files */
export const writeTree = (root, files) => {
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
		writeFileSync(path.join(root, file), text)
	}
}

/** Copies a published OpenZeppelin release without its prebuilt artifacts. @param {'oz4' | 'oz5'} version @param {string} to */
export const copyOpenZeppelin = (version, to) => {
	const from = path.dirname(require.resolve(`${version}/package.json`))
	cpSync(from, to, { recursive: true, filter: (file) => !file.startsWith(path.join(from, 'build')) })
}

export const VAULT = `${HEADER}import "@openzeppelin/contracts/security/ReentrancyGuard.sol";
contract Vault is ReentrancyGuard {
	uint256 public total;
	function deposit() external payable nonReentrant { total += msg.value; }
}
`
export const TOKEN = `${HEADER}import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
contract Token is ERC20 { constructor() ERC20("Token", "TKN") { _mint(msg.sender, 1e18); } }
`
/** Accepts an IERC20, so the caller's IERC20 type has to be the same type. */
export const BANK = `${HEADER}import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
contract Bank { function put(IERC20 token, uint256 amount) external { token.transferFrom(msg.sender, address(this), amount); } }
`
const APP_DIAMOND = `${HEADER}import {Vault} from "vault/Vault.sol";
import {Token} from "token/Token.sol";
contract App { Vault public vault = new Vault(); Token public token = new Token(); }
`
const APP_TOKEN = `${HEADER}import {Token} from "token/Token.sol";
contract App { Token public token = new Token(); }
`
const APP_BANK = `${HEADER}import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Bank} from "bank/Bank.sol";
contract App { Bank public bank = new Bank(); function put(IERC20 token) external { bank.put(token, 1); } }
`
const TOML = '[profile.default]\nsrc = "src"\nlibs = ["lib"]\n'
const REMAP = '@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/\n'

/**
 * @typedef {object} Case
 * @property {string} name
 * @property {string} why
 * @property {boolean} foundry Whether the original is configured with `foundryProject`
 * @property {boolean} [withoutForge]
 * @property {Record<string, 'oz4' | 'oz5'>} contracts Contract name to the OpenZeppelin version its author builds with
 * @property {(root: string) => void} write
 */

/** @param {string} root @param {string} name @param {string} source @param {'oz4' | 'oz5'} oz @param {boolean} declared */
const foundryLibrary = (root, name, source, oz, declared) => {
	const file = `${name[0]?.toUpperCase()}${name.slice(1)}.sol`
	const dir = path.join(root, 'lib', name)
	writeTree(dir, { 'foundry.toml': TOML, [`src/${file}`]: source, ...(declared ? { 'remappings.txt': REMAP } : {}) })
	copyOpenZeppelin(oz, path.join(dir, 'lib/openzeppelin-contracts/contracts'))
}

/** @type {Case[]} */
export const cases = [
	{
		name: 'one library, declared remappings',
		why: 'control: works today',
		foundry: true,
		contracts: { Token: 'oz5' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'src/App.sol': APP_TOKEN })
			foundryLibrary(root, 'token', TOKEN, 'oz5', true)
		},
	},
	{
		name: 'npm packages, nested versions',
		why: 'control: node resolution already isolates versions today',
		foundry: false,
		contracts: { Vault: 'oz4', Token: 'oz5' },
		write: (root) => {
			const app = APP_DIAMOND.replace('vault/', 'vault/src/').replace('token/', 'token/src/')
			writeTree(root, { 'src/App.sol': app })
			writeTree(path.join(root, 'node_modules/vault'), { 'package.json': '{"name":"vault"}', 'src/Vault.sol': VAULT })
			writeTree(path.join(root, 'node_modules/token'), { 'package.json': '{"name":"token"}', 'src/Token.sol': TOKEN })
			copyOpenZeppelin('oz4', path.join(root, 'node_modules/vault/node_modules/@openzeppelin/contracts'))
			copyOpenZeppelin('oz5', path.join(root, 'node_modules/token/node_modules/@openzeppelin/contracts'))
		},
	},
	{
		name: 'two libraries, two OZ versions, declared',
		why: 'each library author pinned a different OpenZeppelin',
		foundry: true,
		contracts: { Vault: 'oz4', Token: 'oz5' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'src/App.sol': APP_DIAMOND })
			foundryLibrary(root, 'vault', VAULT, 'oz4', true)
			foundryLibrary(root, 'token', TOKEN, 'oz5', true)
		},
	},
	{
		name: 'two libraries, two OZ versions, undeclared',
		why: 'same, but nobody wrote remappings.txt',
		foundry: true,
		contracts: { Vault: 'oz4', Token: 'oz5' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'src/App.sol': APP_DIAMOND })
			foundryLibrary(root, 'vault', VAULT, 'oz4', false)
			foundryLibrary(root, 'token', TOKEN, 'oz5', false)
		},
	},
	{
		name: 'two OZ versions, contextual remappings',
		why: 'the fix solc documents, written in the root remappings.txt',
		foundry: true,
		contracts: { Vault: 'oz4', Token: 'oz5' },
		write: (root) => {
			const dep = 'lib/openzeppelin-contracts/contracts/'
			writeTree(root, {
				'foundry.toml': TOML,
				'src/App.sol': APP_DIAMOND,
				'remappings.txt': ['vault', 'token']
					.map((name) => `lib/${name}/:@openzeppelin/contracts/=lib/${name}/${dep}\n`)
					.join(''),
			})
			foundryLibrary(root, 'vault', VAULT, 'oz4', true)
			foundryLibrary(root, 'token', TOKEN, 'oz5', true)
		},
	},
	{
		name: 'forge is not installed',
		why: 'CI image, Windows laptop or browser without the toolchain',
		foundry: true,
		withoutForge: true,
		contracts: { Token: 'oz5' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'src/App.sol': APP_TOKEN })
			foundryLibrary(root, 'token', TOKEN, 'oz5', true)
		},
	},
	{
		name: 'shared IERC20, same OZ version twice',
		why: 'adverse for per-library scopes: two copies must be one type',
		foundry: true,
		contracts: { Bank: 'oz5' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'remappings.txt': REMAP, 'src/App.sol': APP_BANK })
			copyOpenZeppelin('oz5', path.join(root, 'lib/openzeppelin-contracts/contracts'))
			foundryLibrary(root, 'bank', BANK, 'oz5', true)
		},
	},
	{
		name: 'shared IERC20, two OZ versions',
		why: 'adverse: the flat mapping forces one version and compiles',
		foundry: true,
		contracts: { Bank: 'oz4' },
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'remappings.txt': REMAP, 'src/App.sol': APP_BANK })
			copyOpenZeppelin('oz5', path.join(root, 'lib/openzeppelin-contracts/contracts'))
			foundryLibrary(root, 'bank', BANK, 'oz4', true)
		},
	},
	{
		name: 'two root copies, undeclared',
		why: 'negative control: no single right answer, must be an error',
		foundry: true,
		contracts: {},
		write: (root) => {
			writeTree(root, { 'foundry.toml': TOML, 'src/App.sol': TOKEN.replace('Token is', 'App is') })
			copyOpenZeppelin('oz4', path.join(root, 'lib/oz-old/contracts'))
			copyOpenZeppelin('oz5', path.join(root, 'lib/oz-new/contracts'))
		},
	},
]

/**
 * A workspace with many libraries of which the entry reaches a few.
 * @param {string} root @param {{ libraries: number, filesPerLibrary: number, reached: number }} size
 */
export const writeLargeProject = (root, { libraries, filesPerLibrary, reached }) => {
	/** @type {Record<string, string>} */
	const files = { 'foundry.toml': TOML }
	for (let lib = 0; lib < libraries; lib++) {
		files[`lib/lib${lib}/foundry.toml`] = TOML
		for (let file = 0; file < filesPerLibrary; file++) {
			const next = file + 1 < filesPerLibrary ? `import "./F${file + 1}.sol";\n` : ''
			files[`lib/lib${lib}/src/F${file}.sol`] =
				`${HEADER}${next}contract L${lib}F${file} { uint256 public x = ${file}; }\n`
		}
	}
	const imports = Array.from({ length: reached }, (_, lib) => `import "lib${lib}/F0.sol";\n`).join('')
	files['src/App.sol'] = `${HEADER}${imports}contract App {}\n`
	writeTree(root, files)
}
