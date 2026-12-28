import { existsSync, readFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResolvedCompilerConfig } from '@tevm/config'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileAccessObject } from '../types.js'
import { compileContract } from './compileContracts.js'

const config: ResolvedCompilerConfig = {
	jsonAsConst: [],
	cacheDir: '.tevm',
	foundryProject: false,
	libs: [],
	remappings: {},
}

const absolutePathContext = join(__dirname, '..', '..', '..', '..')

describe('compileContract', () => {
	const mockLogger = {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		log: vi.fn(),
	}

	const fao: FileAccessObject = {
		existsSync,
		readFile,
		readFileSync,
		exists: async (path: string) => {
			try {
				await access(path)
				return true
			} catch (_e) {
				return false
			}
		},
	}

	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('should successfully compile a contract without errors', async () => {
		expect(
			JSON.stringify(
				await compileContract(
					'./Contract.sol',
					join(__dirname, '..', 'fixtures', 'basic'),
					config,
					false,
					false,
					fao,
					mockLogger,
					require('solc'),
				),
				null,
				2,
			).replaceAll(absolutePathContext, ''),
		).toMatchSnapshot()
	})

	it('should successfully compile a contract with AST included', async () => {
		const result = await compileContract(
			'./Contract.sol',
			join(__dirname, '..', 'fixtures', 'basic'),
			config,
			true, // includeAst = true
			false,
			fao,
			mockLogger,
			require('solc'),
		)

		expect(result.asts).toBeDefined()
		const asts = result.asts || {}
		expect(Object.keys(asts).length).toBeGreaterThan(0)
	})

	it('should successfully compile a contract with bytecode included', async () => {
		const result = await compileContract(
			'./Contract.sol',
			join(__dirname, '..', 'fixtures', 'basic'),
			config,
			false,
			true, // includeBytecode = true
			fao,
			mockLogger,
			require('solc'),
		)

		// Check if bytecode is included in the output
		expect(result.artifacts?.['WagmiMintExample']?.evm?.bytecode?.object).toMatch(/^(?:[0-9a-f]{2})+$/i)
	})

	it('should handle read errors appropriately', async () => {
		// Create a custom fao that will fail on specific file reads
		const failingFao: FileAccessObject = {
			...fao,
			readFile: async (file: string, encoding: BufferEncoding) => {
				if (file.includes('NonExistentContract.sol')) {
					throw new Error('File not found')
				}
				return fao.readFile(file, encoding)
			},
		}

		await expect(
			compileContract(
				'./NonExistentContract.sol',
				join(__dirname, '..', 'fixtures', 'basic'),
				config,
				false,
				false,
				failingFao,
				mockLogger,
				require('solc'),
			),
		).rejects.toThrow()

		expect(mockLogger.error).toHaveBeenCalled()
	})

	it('should handle exists errors appropriately', async () => {
		// Create a custom fao that will fail on file existence checks
		const failingFao: FileAccessObject = {
			...fao,
			exists: async (file: string) => {
				if (file.includes('ErrorContract.sol')) {
					throw new Error('Permission denied')
				}
				return fao.exists(file)
			},
		}

		await expect(
			compileContract(
				'./ErrorContract.sol',
				join(__dirname, '..', 'fixtures', 'basic'),
				config,
				false,
				false,
				failingFao,
				mockLogger,
				require('solc'),
			),
		).rejects.toThrow()

		expect(mockLogger.error).toHaveBeenCalled()
	})

	it('should verify correct handling of compilation with different solc versions', async () => {
		// Create a mock solc with additional properties to ensure they're used
		const mockSolc = {
			...require('solc'),
			version: () => 'Mock Solc Version',
			compile: vi.fn().mockImplementation(require('solc').compile),
		}

		const result = await compileContract(
			'./Contract.sol',
			join(__dirname, '..', 'fixtures', 'basic'),
			config,
			false,
			false,
			fao,
			mockLogger,
			mockSolc,
		)

		expect(result).toBeDefined()
		expect(result.artifacts).toBeDefined()
		expect(mockSolc.compile).toHaveBeenCalled()
	})

	it('should handle explicit solc compilation errors correctly', async () => {
		// Create a mock solc that returns errors
		const mockSolcWithErrors = {
			compile: vi.fn().mockReturnValue({
				errors: [
					{
						type: 'Error',
						component: 'general',
						severity: 'error',
						message: 'Mock solc compilation error',
						formattedMessage: 'Mock solc compilation error',
					},
				],
			}),
		}

		await expect(
			compileContract(
				'./Contract.sol',
				join(__dirname, '..', 'fixtures', 'basic'),
				config,
				false,
				false,
				fao,
				mockLogger,
				mockSolcWithErrors,
			),
		).rejects.toThrow('Compilation failed')

		expect(mockLogger.error).toHaveBeenCalled()
		expect(mockSolcWithErrors.compile).toHaveBeenCalled()
	})
})

describe('compileContract module raw code', () => {
	it('keeps the disk bytes in rawCode while solc receives the rewritten code', async () => {
		const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
		const { tmpdir } = await import('node:os')
		const basedir = mkdtempSync(join(tmpdir(), 'tevm-rawcode-'))
		try {
			writeFileSync(join(basedir, 'A.sol'), 'pragma solidity ^0.8.0;\nimport "./B.sol";\ncontract A is B {}\n')
			writeFileSync(join(basedir, 'B.sol'), 'pragma solidity ^0.8.0;\ncontract B {}\n')
			const fao: FileAccessObject = {
				existsSync,
				readFile,
				readFileSync,
				exists: async (path: string) => existsSync(path),
			}
			const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() }
			const result = await compileContract('./A.sol', basedir, config, false, false, fao, logger, require('solc'))
			const ids = Object.keys(result.modules)
			expect(ids.length).toBe(2)
			for (const id of ids) {
				// bundler-cache hashes rawCode, so it must equal the file it later re-reads
				expect(result.modules[id]?.rawCode).toBe(readFileSync(id, 'utf8'))
			}
			const entry = ids.find((id) => id.endsWith('/A.sol')) as string
			expect((result.solcInput?.sources[entry] as { content?: string } | undefined)?.content).not.toBe(
				result.modules[entry]?.rawCode,
			)
		} finally {
			rmSync(basedir, { recursive: true, force: true })
		}
	})
})
