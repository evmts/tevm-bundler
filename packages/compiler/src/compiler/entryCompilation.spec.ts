import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { describe, expect, it, vi } from 'vitest'
import { resolveArtifacts } from '../resolveArtifacts.js'
import { resolveArtifactsSync } from '../resolveArtifactsSync.js'
import type { FileAccessObject } from '../types.js'
import { compileContract } from './compileContracts.js'
import { resolveEntryPathSync } from './compileContractsSync.js'

const ROOT = '/tevm-entry-vfs'
const ENTRY = `${ROOT}/Entry.sol`
const BOX = `${ROOT}/Box.sol`
const HEADER = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const BOX_SOURCE = `${HEADER}contract Box { function read() external pure returns (uint256) { return 42; } }`

class MapFiles implements FileAccessObject {
	readonly files: Map<string, string>

	constructor(sources: Record<string, string>) {
		this.files = new Map(Object.entries(sources))
	}
	async readFile(path: string) {
		return this.readFileSync(path)
	}
	readFileSync(path: string) {
		const source = this.files.get(path)
		if (source === undefined) throw new Error(`ENOENT: ${path}`)
		return source
	}
	async exists(path: string) {
		return this.files.has(path)
	}
	existsSync(path: string) {
		return this.files.has(path)
	}
}

const makeLogger = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() })

describe.each([
	{ name: 'resolveArtifacts', resolve: resolveArtifacts },
	{ name: 'resolveArtifactsSync', resolve: resolveArtifactsSync },
])('$name entry compilation', ({ resolve }) => {
	it('recovers the ABI and AST if optional source maps hit the stack limit', async () => {
		// Valid Solidity that fails code generation with "Stack too deep"
		const params = Array.from({ length: 17 }, (_, i) => `uint256 a${i + 1}`).join(', ')
		const source = `${HEADER}contract Wide { function f(${params}) external pure returns (uint256) { return a1; } }`
		const files = new MapFiles({ [ENTRY]: source })
		const result = await resolve(ENTRY, ROOT, makeLogger(), defaultConfig, true, false, files, solc)

		expect(result.artifacts['Wide']?.abi).toMatchObject([{ type: 'function', name: 'f' }])
		expect(result.asts?.[ENTRY]).toMatchObject({ nodeType: 'SourceUnit' })
		expect(result.artifacts['Wide']?.evm).toBeUndefined()
		expect(result.solcOutput?.contracts?.[ENTRY]?.['Wide']?.metadata).toEqual(expect.any(String))
		expect(result.solcInput?.settings?.outputSelection?.['*']?.['*']).not.toContain('evm.bytecode.sourceMap')
		const withBytecode = async () => resolve(ENTRY, ROOT, makeLogger(), defaultConfig, true, true, files, solc)
		await expect(withBytecode()).rejects.toThrow('Compilation failed')
	})

	it.each([false, true])('keeps source maps for ordinary AST requests (bytecode %s)', async (bytecode) => {
		const files = new MapFiles({ [BOX]: BOX_SOURCE })
		const result = await resolve(BOX, ROOT, makeLogger(), defaultConfig, true, bytecode, files, solc)
		const code = { sourceMap: expect.any(String) }
		expect(result.artifacts['Box']).toMatchObject({ evm: { bytecode: code, deployedBytecode: code } })
	})

	it.each([false, true])('rejects output missing both contracts and sources (AST %s)', async (includeAst) => {
		const files = new MapFiles({ [BOX]: BOX_SOURCE })
		const compiler = { compile: () => ({}) }
		const run = async () => resolve(BOX, ROOT, makeLogger(), defaultConfig, includeAst, false, files, compiler)
		await expect(run()).rejects.toThrow('Compilation failed')
	})

	it('accepts an ABI-only request for a file containing only type definitions', async () => {
		const files = new MapFiles({ [ENTRY]: `${HEADER}struct Point { uint256 x; }` })
		const result = await resolve(ENTRY, ROOT, makeLogger(), defaultConfig, false, false, files, solc)
		expect(result.artifacts).toEqual({})
		expect(result.asts).toBeUndefined()
		expect(Object.keys(result.modules)).toEqual([ENTRY])
	})

	it.each([
		{ label: 'struct-only', sources: { [ENTRY]: `${HEADER}struct Point { uint256 x; }` } },
		{ label: 'barrel', sources: { [ENTRY]: `${HEADER}import {Box} from "./Box.sol";`, [BOX]: BOX_SOURCE } },
	])('returns empty artifacts for a $label entry file', async ({ sources }) => {
		const logger = makeLogger()
		const result = await resolve(ENTRY, ROOT, logger, defaultConfig, true, false, new MapFiles(sources), solc)

		expect(result.artifacts).toEqual({})
		expect(Object.keys(result.modules).sort()).toEqual(Object.keys(sources).sort())
		expect(Object.keys(result.asts ?? {}).sort()).toEqual(Object.keys(sources).sort())
		expect(logger.error).not.toHaveBeenCalled()
	})
})

describe('resolveEntryPathSync', () => {
	it('calls existsSync on its file access object', () => {
		expect(resolveEntryPathSync('./Box.sol', ROOT, new MapFiles({ [BOX]: BOX_SOURCE }))).toBe(BOX)
	})
})

describe('compileContract warnings', () => {
	it('logs the heading before the details', async () => {
		const logger = makeLogger()
		// The missing SPDX identifier produces exactly one warning
		const files = new MapFiles({ [BOX]: BOX_SOURCE.replace('// SPDX-License-Identifier: MIT\n', '') })
		await compileContract(BOX, ROOT, defaultConfig, false, false, files, logger, solc)
		expect(logger.warn.mock.calls).toEqual([
			['Compilation warnings:'],
			[[expect.objectContaining({ severity: 'warning' })]],
		])
	})
})
