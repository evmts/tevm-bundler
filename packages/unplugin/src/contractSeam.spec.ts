/**
 * Integration test of the seam between the bundler and `@tevm/contract`.
 *
 * `e2e.spec.ts` checks the shape of the generated module. This file executes it: Solidity goes
 * through the public plugin, the generated module creates its contract with a published
 * `@tevm/contract`, and the resulting actions run in an in-process EVM. No network is used.
 */
import { createHash } from 'node:crypto'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createEVM } from '@ethereumjs/evm'
import { type Address, createAddressFromString } from '@ethereumjs/util'
import {
	decodeErrorResult,
	decodeEventLog,
	decodeFunctionResult,
	encodeDeployData,
	encodeEventTopics,
	encodeFunctionData,
	hexToBytes,
	toHex,
} from 'viem'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { tevmUnplugin } from './index.js'

const require = createRequire(import.meta.url)
const packageDirectory = fileURLToPath(new URL('..', import.meta.url))

/** The supported release and an older one that a project may still have installed. */
const contractPackages = {
	current: '@tevm/contract',
	older: '@tevm/contract-next-142',
}

const vaultSource = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Vault {
	struct Receipt { address owner; uint256 total; }
	mapping(address => uint256) internal totals;
	event Deposited(address indexed owner, uint256 amount);
	event Audit(uint256 indexed total) anonymous;
	error Insufficient(uint256 available, uint256 required);
	constructor(uint256 seed) { totals[msg.sender] = seed; }
	function balance() external view returns (uint256) { return totals[msg.sender]; }
	function balance(address who) external view returns (uint256) { return totals[who]; }
	function deposit(uint256 amount) external returns (Receipt memory) {
		totals[msg.sender] += amount;
		emit Deposited(msg.sender, amount);
		emit Audit(totals[msg.sender]);
		return Receipt(msg.sender, totals[msg.sender]);
	}
	function withdraw(uint256 amount) external {
		if (totals[msg.sender] < amount) revert Insufficient(totals[msg.sender], amount);
		totals[msg.sender] -= amount;
	}
}
`

/** Same ABI, different behavior: nothing in the ABI reveals this change. */
const driftedVaultSource = vaultSource.replace('+= amount;', '+= amount + 1;')

const linkedSource = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
library Doubler { function twice(uint256 x) external pure returns (uint256) { return 2 * x; } }
contract Linked { function run(uint256 x) external pure returns (uint256) { return Doubler.twice(x); } }
`

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** Blanks the source hash that solc appends to bytecode. The hash covers absolute source paths. */
const withoutSourceHash = (code: string) =>
	code.replace(/a264697066735822[0-9a-f]{68}64736f6c6343[0-9a-f]{6}0033/g, '<metadata>')

describe('bundler output executed through @tevm/contract', { timeout: 120_000 }, () => {
	let root: string
	let cwd: string

	const createProject = (name: string, contractPackage: string, vault = vaultSource) => {
		const project = join(root, name)
		mkdirSync(join(project, 'contracts'), { recursive: true })
		mkdirSync(join(project, 'node_modules/@tevm'), { recursive: true })
		symlinkSync(
			dirname(require.resolve(`${contractPackage}/package.json`)),
			join(project, 'node_modules/@tevm/contract'),
			'junction',
		)
		writeFileSync(
			join(project, 'tsconfig.json'),
			JSON.stringify({ compilerOptions: { plugins: [{ name: '@tevm/ts-plugin' }] } }),
		)
		writeFileSync(join(project, 'contracts/Vault.s.sol'), vault)
		writeFileSync(join(project, 'contracts/Linked.s.sol'), linkedSource)
		return project
	}

	const metadataPath = (project: string, file: string) => join(project, '.tevm/contracts', file, 'metadata.json')

	/** Runs a new plugin instance in `project`, as a separate build would. */
	const build = async (project: string, file = 'Vault.s.sol') => {
		cwd = project
		const plugin = (tevmUnplugin as any)({})
		const context = { addWatchFile: () => {} }
		await plugin.buildStart.call(context)
		const code: string = await plugin.load.call(context, join(project, 'contracts', file))
		// The plugin writes the cache in the background, metadata last.
		await vi.waitFor(() => expect(existsSync(metadataPath(project, file))).toBe(true), { timeout: 5_000 })
		return { plugin, code }
	}

	let moduleCount = 0
	const importGenerated = async (project: string, code: string) => {
		const file = join(project, `generated-${moduleCount++}.mjs`)
		writeFileSync(file, code)
		return import(/* @vite-ignore */ pathToFileURL(file).href)
	}

	const loadVault = async (project: string) => (await importGenerated(project, (await build(project)).code)).Vault

	const deploy = async (vault: any, seed: bigint) => {
		const evm = await createEVM()
		const { createdAddress, execResult } = await evm.runCall({
			data: hexToBytes(encodeDeployData(vault.deploy(seed))),
			gasLimit: 5_000_000n,
		})
		expect(execResult.exceptionError).toBeUndefined()
		const address = createdAddress as Address
		const call = async (action: any) => {
			const result = await evm.runCall({
				to: createAddressFromString(action.to),
				data: hexToBytes(encodeFunctionData(action)),
				gasLimit: 1_000_000n,
			})
			return { ...result.execResult, data: toHex(result.execResult.returnValue) }
		}
		const deployedCode = toHex(await evm.stateManager.getCode(address))
		return { vault: vault.withAddress(address.toString()), call, deployedCode }
	}

	const read = async (call: any, action: any): Promise<any> => {
		const { data, exceptionError } = await call(action)
		expect(exceptionError).toBeUndefined()
		return decodeFunctionResult({ ...action, data })
	}

	beforeAll(() => {
		// `tmp/` is ignored by git and biome.
		const parent = join(packageDirectory, 'tmp')
		mkdirSync(parent, { recursive: true })
		root = mkdtempSync(join(parent, 'seam-'))
		cwd = root
		vi.spyOn(process, 'cwd').mockImplementation(() => cwd)
	})

	afterAll(() => {
		vi.restoreAllMocks()
		rmSync(root, { recursive: true, force: true })
	})

	it('deploys, reads, writes and decodes logs, including overloads and anonymous events', async () => {
		const { vault, call, deployedCode } = await deploy(
			await loadVault(createProject('success', contractPackages.current)),
			5n,
		)
		const sender = `0x${'00'.repeat(20)}` as const
		expect(deployedCode).toBe(vault.deployedBytecode)
		expect(await read(call, vault.read.balance())).toBe(5n)

		const action = vault.write.deposit(7n)
		const { data, exceptionError, logs } = await call(action)
		expect(exceptionError).toBeUndefined()
		expect(decodeFunctionResult({ ...action, data })).toEqual({ owner: sender, total: 12n })
		expect(await read(call, vault.read.balance(sender))).toBe(12n)

		const [deposited, audit] = (logs ?? []).map(([, topics, logData]) => ({
			topics: topics.map((topic) => toHex(topic)) as any,
			data: toHex(logData),
		}))
		const filter = vault.events.Deposited({ args: { owner: sender } })
		expect(deposited?.topics).toEqual(encodeEventTopics(filter))
		expect(decodeEventLog({ abi: filter.abi, ...deposited } as any)).toEqual({
			eventName: 'Deposited',
			args: { owner: sender, amount: 7n },
		})
		// An anonymous event has no signature topic, so the flag must survive code generation.
		expect(vault.events.Audit({}).abi).toMatchObject([{ name: 'Audit', anonymous: true }])
		expect(audit?.topics).toEqual([toHex(12n, { size: 32 })])
	})

	it('decodes a custom error from the ABI of the action that reverted', async () => {
		const { vault, call } = await deploy(await loadVault(createProject('revert', contractPackages.current)), 5n)
		const action = vault.write.withdraw(100n)
		const { data, exceptionError } = await call(action)
		expect(exceptionError?.error).toBe('revert')
		expect(decodeErrorResult({ abi: action.abi, data })).toMatchObject({
			errorName: 'Insufficient',
			args: [5n, 100n],
		})
		expect(await read(call, vault.read.balance())).toBe(5n)
	})

	it('shows what an older installed @tevm/contract changes', async () => {
		const current = await loadVault(createProject('drift-current', contractPackages.current))
		const project = createProject('drift-older', contractPackages.older)
		const { plugin, code } = await build(project)
		const older = (await importGenerated(project, code)).Vault

		// The plugin sends the import to the copy installed in the project.
		const resolved = await plugin.resolveId('@tevm/contract', undefined)
		const manifest = JSON.parse(readFileSync(join(dirname(resolved), '../package.json'), 'utf8'))
		expect(manifest).toMatchObject({ name: '@tevm/contract', version: '1.0.0-next.142' })

		// Calls encode to the same bytes, so successful calls do not reveal the older version.
		const address = `0x${'11'.repeat(20)}`
		for (const [method, args] of [
			['deposit', [7n]],
			['withdraw', [100n]],
		] as const) {
			expect(encodeFunctionData(older.withAddress(address).write[method](...args))).toBe(
				encodeFunctionData(current.withAddress(address).write[method](...args)),
			)
		}

		// Its actions omit custom errors, so the same revert cannot be decoded from the action.
		const { vault, call } = await deploy(older, 5n)
		const action = vault.write.withdraw(100n)
		const { data } = await call(action)
		expect(() => decodeErrorResult({ abi: action.abi, data })).toThrow(/not found on ABI/)
		// The contract's complete ABI still decodes it.
		expect(decodeErrorResult({ abi: vault.abi, data }).errorName).toBe('Insufficient')
		// This is also a cheap runtime check for the older version.
		expect(older.write.withdraw.functionName).toBeUndefined()
		expect(current.write.withdraw.functionName).toBe('withdraw')
	})

	it('detects a deployment built from different source with an identical ABI', async () => {
		const expected = await loadVault(createProject('source-expected', contractPackages.current))
		const drifted = await loadVault(createProject('source-drifted', contractPackages.current, driftedVaultSource))
		expect(drifted.abi).toEqual(expected.abi)

		const { vault, call, deployedCode } = await deploy(drifted, 5n)
		// The stale binding decodes a well-formed but wrong total.
		const action = expected.withAddress(vault.address).write.deposit(7n)
		expect(await read(call, action)).toMatchObject({ total: 13n })
		// Only the generated runtime bytecode reveals it.
		expect(withoutSourceHash(deployedCode)).not.toBe(withoutSourceHash(expected.deployedBytecode))
		expect(deployedCode).toBe(drifted.deployedBytecode)
	})

	it('leaves library placeholders in bytecode, which fails before anything is deployed', async () => {
		const project = createProject('linked', contractPackages.current)
		const { code } = await build(project, 'Linked.s.sol')
		const { Linked } = await importGenerated(project, code)
		expect(Linked.bytecode).toMatch(/__\$[0-9a-f]{34}\$__/)
		expect(() => hexToBytes(encodeDeployData(Linked.deploy()))).toThrow(/Invalid byte sequence/)
	})

	it('recompiles when a cached artifact was modified', async () => {
		const project = createProject('tampered', contractPackages.current)
		const { code } = await build(project)
		const artifacts = join(dirname(metadataPath(project, 'Vault.s.sol')), 'artifacts.json')
		const original = readFileSync(artifacts, 'utf8')
		writeFileSync(artifacts, original.replaceAll('Insufficient', 'Insufficienz'))
		expect(readFileSync(artifacts, 'utf8')).not.toBe(original)
		expect((await build(project)).code).toBe(code)
	})

	it('does not serve the original contract for an edited copy of a project and its cache', async () => {
		const original = createProject('original', contractPackages.current)
		await build(original)
		const copy = join(root, 'copy')
		cpSync(original, copy, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true })
		writeFileSync(join(copy, 'contracts/Vault.s.sol'), driftedVaultSource)

		const { vault, call } = await deploy(await loadVault(copy), 5n)
		expect(await read(call, vault.write.deposit(7n))).toMatchObject({ total: 13n })
	})

	it('generates the same module on every cold build', async () => {
		const project = createProject('reproducible', contractPackages.current)
		const digests = new Set<string>()
		let code = ''
		for (let run = 0; run < 5; run++) {
			code = (await build(project)).code
			digests.add(digest(code))
			renameSync(join(project, '.tevm'), join(project, `.tevm-${run}`))
		}
		expect(digests.size).toBe(1)

		// In another directory only the source hash inside the bytecode differs.
		const elsewhere = (await build(createProject('reproducible-elsewhere', contractPackages.current))).code
		expect(digest(elsewhere)).not.toBe(digest(code))
		expect(digest(withoutSourceHash(elsewhere))).toBe(digest(withoutSourceHash(code)))
	})
})
