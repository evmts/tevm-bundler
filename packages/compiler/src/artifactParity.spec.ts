import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultConfig } from '@tevm/config'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveArtifacts, resolveArtifactsSync } from './index.js'
import type { FileAccessObject, ResolvedArtifacts } from './types.js'

const solc = createRequire(import.meta.url)('solc')
const fao: FileAccessObject = {
	readFile: (path, encoding) => readFile(path, { encoding }),
	readFileSync: (path, encoding) => readFileSync(path, encoding),
	existsSync,
	exists: async (path) => existsSync(path),
}

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const magic = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f91'
const editedMagic = 'b7c6d5e4f3a2918273645546372819a0b7c6d5e4f3a2918273645546372819a3'
const constants = (value: string) => `${header}uint256 constant MAGIC = 0x${value};\n`

const mainSource = `${header}
import { Vault as BaseVault } from './lib/Vault.sol';
import { MAGIC } from './shared/Constants.sol';
interface IMarker { function ping() external; }
abstract contract Shell { function pong() external virtual; }
contract Peer { function decimals() external pure returns (uint8) { return 18; } }
contract Vault is BaseVault {
	address public immutable owner;
	constructor(address initialOwner) { owner = initialOwner; }
	function balanceOf(address account) external pure returns (uint256 balance) {
		balance = account == address(0) ? MAGIC : 0;
	}
}
`
const baseSource = `${header}
import { MAGIC } from '../shared/Constants.sol';
contract Vault { function totalSupply() external pure returns (uint256) { return MAGIC; } }
`

const param = (type: string, name = '') => ({ internalType: type, name, type })
const fn = (name: string, inputs: object[], outputs: object[], stateMutability: string) => ({
	inputs,
	name,
	outputs,
	stateMutability,
	type: 'function',
})
const bytecode = ({ artifacts }: ResolvedArtifacts, name: string, kind: 'bytecode' | 'deployedBytecode') =>
	(artifacts[name]?.evm?.[kind]?.object ?? '').replace(/^0x/, '')

describe('sync and async artifacts from real solc', { timeout: 30_000 }, () => {
	let root: string
	let main: string
	let base: string
	let shared: string

	beforeEach(() => {
		root = realpathSync(mkdtempSync(join(tmpdir(), 'tevm-artifact-parity-')))
		main = join(root, 'Main.sol')
		base = join(root, 'lib', 'Vault.sol')
		shared = join(root, 'shared', 'Constants.sol')
		mkdirSync(join(root, 'lib'))
		mkdirSync(join(root, 'shared'))
		writeFileSync(main, mainSource)
		writeFileSync(base, baseSource)
		writeFileSync(shared, constants(magic))
		// Never imported, so its invalid source must not affect compilation.
		writeFileSync(join(root, 'Unrelated.sol'), 'this is not solidity')
	})

	afterEach(() => rmSync(root, { recursive: true, force: true }))

	const compileBoth = async (includeBytecode: boolean) => {
		const sync = resolveArtifactsSync(main, root, console, defaultConfig, false, includeBytecode, fao, solc)
		const async = await resolveArtifacts(main, root, console, defaultConfig, false, includeBytecode, fao, solc)
		expect(async).toEqual(sync)
		return sync
	}

	it('returns only entry contracts, preferring them over an imported contract of the same name', async () => {
		const result = await compileBoth(true)
		const { artifacts, modules } = result

		expect(Object.keys(artifacts).sort()).toEqual(['IMarker', 'Peer', 'Shell', 'Vault'])
		for (const [name, artifact] of Object.entries(artifacts)) expect(artifact.contractName).toBe(name)
		expect(artifacts['IMarker']?.abi).toEqual([fn('ping', [], [], 'nonpayable')])
		expect(artifacts['Shell']?.abi).toEqual([fn('pong', [], [], 'nonpayable')])
		expect(artifacts['Peer']?.abi).toEqual([fn('decimals', [], [param('uint8')], 'pure')])
		expect(artifacts['Vault']?.abi).toEqual([
			{ inputs: [param('address', 'initialOwner')], stateMutability: 'nonpayable', type: 'constructor' },
			fn('balanceOf', [param('address', 'account')], [param('uint256', 'balance')], 'pure'),
			fn('owner', [], [param('address')], 'view'),
			fn('totalSupply', [], [param('uint256')], 'pure'),
		])

		expect(Object.keys(modules).sort()).toEqual([main, base, shared].sort())
		expect([...(modules[main]?.importedIds ?? [])].sort()).toEqual([base, shared].sort())
		expect(modules[base]?.importedIds).toEqual([shared])
		expect(modules[shared]?.importedIds).toEqual([])

		const runtime = bytecode(result, 'Vault', 'deployedBytecode')
		// PUSH4 selectors: balanceOf(address), owner(), and the inherited totalSupply().
		for (const selector of ['70a08231', '8da5cb5b', '18160ddd']) expect(runtime).toContain(`63${selector}`)
		expect(runtime).toContain(magic)
		expect(bytecode(result, 'Vault', 'bytecode')).toContain(runtime)
		expect(bytecode(result, 'Peer', 'deployedBytecode')).toContain('63313ce567')
		expect(bytecode(result, 'Peer', 'deployedBytecode')).not.toContain(magic)
		for (const name of ['IMarker', 'Shell']) expect(bytecode(result, name, 'bytecode')).toBe('')
	})

	it('omits bytecode without changing names, ABIs or modules', async () => {
		const full = await compileBoth(true)
		const abiOnly = await compileBoth(false)
		const abis = ({ artifacts }: ResolvedArtifacts) =>
			Object.fromEntries(Object.entries(artifacts).map(([name, { abi }]) => [name, abi]))

		expect(abis(abiOnly)).toEqual(abis(full))
		expect(abiOnly.modules).toEqual(full.modules)
		for (const name of Object.keys(full.artifacts)) {
			expect(bytecode(abiOnly, name, 'bytecode')).toBe('')
			expect(bytecode(abiOnly, name, 'deployedBytecode')).toBe('')
		}
	})

	it('recompiles an edited transitive import without changing the ABI', async () => {
		const before = await compileBoth(true)
		writeFileSync(shared, constants(editedMagic))
		const after = await compileBoth(true)

		expect(after.artifacts['Vault']?.abi).toEqual(before.artifacts['Vault']?.abi)
		expect(bytecode(after, 'Vault', 'deployedBytecode')).toContain(editedMagic)
		expect(bytecode(after, 'Vault', 'deployedBytecode')).not.toContain(magic)
	})

	it('fails in both modes when a transitive import has a type error', async () => {
		writeFileSync(shared, `${header}uint256 constant MAGIC = "not a number";\n`)
		const args = [main, root, console, defaultConfig, false, true, fao, solc] as const

		expect(() => resolveArtifactsSync(...args)).toThrow('Compilation failed')
		await expect(resolveArtifacts(...args)).rejects.toThrow('Compilation failed')
	})
})
