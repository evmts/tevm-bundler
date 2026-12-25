/** Synthetic projects, written to a fresh directory that the caller owns. */
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

/** `PORT_4200_TMP` moves the projects off the system temp directory. They are left in place for inspection. */
export const freshDir = (label = 'port-4200') => {
	const base = process.env['PORT_4200_TMP'] ?? tmpdir()
	fs.mkdirSync(base, { recursive: true })
	return fs.realpathSync(fs.mkdtempSync(join(base, `${label}-`)))
}

/** @param {string} root @param {Record<string, string>} files */
export const write = (root, files) => {
	for (const [name, content] of Object.entries(files)) {
		fs.mkdirSync(dirname(join(root, name)), { recursive: true })
		fs.writeFileSync(join(root, name), content)
	}
	return root
}

const head = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n'

export const vaultFiles = {
	'src/Vault.sol': `${head}
import {ERC20} from "@oz/token/ERC20/ERC20.sol";
import {Ownable} from "@oz/access/Ownable.sol";
import {Fees} from "./math/Fees.sol";

/// A share token – fees are rounded down. "import './Ghost.sol';" in a comment is not an import.
contract Vault is ERC20, Ownable {
    uint256 public totalAssets;

    constructor(address owner_) ERC20("Vault Share", "vSHR") Ownable(owner_) {}

    function deposit(uint256 assets) external returns (uint256 shares) {
        shares = Fees.afterFee(assets);
        totalAssets += assets;
        _mint(msg.sender, shares);
    }

    function sweep(address to) external onlyOwner {
        _mint(to, totalAssets - totalSupply());
    }
}
`,
	'src/math/Fees.sol': `${head}
library Fees {
    /// 30 bps – never more than the amount
    function afterFee(uint256 amount) internal pure returns (uint256) {
        return amount - fee(amount);
    }

    function fee(uint256 amount) internal pure returns (uint256) {
        return (amount * BPS) / 10_000;
    }
}

import {BPS} from "./Constants.sol";

function feeOf(uint256 amount) pure returns (uint256) {
    return Fees.fee(amount);
}
`,
	'src/math/Constants.sol': `${head}\nuint256 constant BPS = 30;\n`,
}

/** A Foundry-shaped project that depends on the published OpenZeppelin sources. */
export const vaultProject = (/** @type {string} */ root) => {
	write(root, vaultFiles)
	const oz = dirname(require.resolve('@openzeppelin/contracts/package.json'))
	fs.cpSync(oz, join(root, 'lib/openzeppelin-contracts/contracts'), {
		recursive: true,
		filter: (path) => !path.slice(oz.length).startsWith('/build'),
	})
	return {
		root,
		entry: join(root, 'src/Vault.sol'),
		remappings: { '@oz/': `${root}/lib/openzeppelin-contracts/contracts/` },
		libs: [],
	}
}

/** @param {string} dir @returns {string[]} */
export const solidityFiles = (dir) =>
	fs
		.readdirSync(dir, { recursive: true, encoding: 'utf8' })
		.filter((name) => name.endsWith('.sol'))
		.map((name) => fs.readFileSync(join(dir, name), 'utf8'))

/**
 * Builds the project with a real `forge`, using the same solc-js build as every other arm through a small shim.
 * Also returns the remappings from `forge config --json`, which is where `@tevm/config` reads them.
 * @param {{ root: string }} project
 * @param {string} forge Path to the binary
 * @param {{ evmVersion: string, optimizer?: boolean, detectRemappings?: boolean }} options
 */
export const forgeBuild = ({ root }, forge, { evmVersion, optimizer = false, detectRemappings = false }) => {
	const shim = join(root, '.solc-shim.sh')
	const script = fileURLToPath(new URL('./solcShim.js', import.meta.url))
	fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
	fs.writeFileSync(
		join(root, 'foundry.toml'),
		`[profile.default]
src = "src"
out = "out"
libs = ["lib"]
solc = "${shim}"
evm_version = "${evmVersion}"
optimizer = ${optimizer}
optimizer_runs = 200
auto_detect_remappings = ${detectRemappings}
remappings = ["@oz/=lib/openzeppelin-contracts/contracts/"]
extra_output = ["metadata"]
`,
	)
	const run = (/** @type {string[]} */ ...args) => {
		const { status, stdout, stderr } = spawnSync(forge, args, {
			cwd: root,
			encoding: 'utf8',
			env: { PATH: process.env['PATH'], HOME: root, FOUNDRY_OFFLINE: 'true' },
		})
		if (status !== 0) throw new Error(`forge ${args[0]} failed:\n${stdout}\n${stderr}`)
		return stdout
	}
	run('build', '--offline', '--force', '--root', root, 'src')
	const json = JSON.parse(fs.readFileSync(join(root, 'out/Vault.sol/Vault.json'), 'utf8'))
	/** @type {string[]} */
	const configured = JSON.parse(run('config', '--json')).remappings
	return {
		creation: json.bytecode.object.replace(/^0x/, ''),
		runtime: json.deployedBytecode.object.replace(/^0x/, ''),
		remappings: Object.fromEntries(
			configured.map((entry) => {
				const at = entry.indexOf('=')
				return [entry.slice(0, at), `${root}/${entry.slice(at + 1)}`]
			}),
		),
	}
}

/** mulberry32 */
const random = (/** @type {number} */ seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * A random graph over nested directories: relative, remapped, `libs` and `node_modules` imports, cycles, and
 * remappings that would hijack a relative import if solc were left to resolve it alone.
 */
export const randomProject = (/** @type {string} */ root, /** @type {number} */ seed) => {
	const next = random(seed)
	const pick = (/** @type {any[]} */ items) => items[Math.floor(next() * items.length)]
	const dirs = [
		'src',
		'src/a',
		'src/a/b',
		'lib/x/src',
		'lib/x/src/a',
		'vendor',
		'node_modules/@s/p',
		'node_modules/@s/p/a',
	]
	const names = Array.from({ length: 9 }, (_, i) => `${i === 0 ? 'src' : pick(dirs)}/C${i}.sol`)
	const remappings = {
		'@x/': `${root}/lib/x/src/`,
		'@x/a/': `${root}/lib/x/src/a/`,
		'src/a/': `${root}/vendor/`,
		...(next() < 0.5 ? { 'lib/': `${root}/vendor/` } : {}),
	}
	/** @type {Record<string, string>} */
	const files = {}
	names.forEach((name, i) => {
		/** @type {Set<string>} */
		const lines = new Set()
		for (let k = 0; k < 3; k++) {
			const to = pick(i === 0 ? names.slice(1) : names)
			let path = join('/', dirname(name)) === join('/', dirname(to)) ? `./${to.split('/').at(-1)}` : ''
			if (!path) path = `${'../'.repeat(dirname(name).split('/').length)}${to}`
			if (to.startsWith('lib/x/src/') && next() < 0.7) path = to.replace('lib/x/src/', '@x/')
			if (to.startsWith('vendor/') && next() < 0.7) path = to.replace('vendor/', '')
			if (to.startsWith('node_modules/') && next() < 0.7) path = to.replace('node_modules/', '')
			lines.add(`import {${to.split('/').at(-1)?.slice(0, -4)}} from "${path}";`)
		}
		const own = `C${i}`
		const imports = [...lines].filter((line) => !line.includes(`{${own}}`))
		files[name] = `pragma solidity ^0.8.24;\n${imports.join('\n')}\ncontract ${own} { uint256 public v${i} = ${i}; }\n`
	})
	write(root, files)
	return { root, entry: join(root, /** @type {string} */ (names[0])), remappings, libs: [`${root}/vendor`] }
}
