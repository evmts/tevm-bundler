import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultConfig, type ResolvedCompilerConfig } from '@tevm/config'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileAccessObject } from '../types.js'
import { compileContractSync } from './compileContractsSync.js'

const config: ResolvedCompilerConfig = {
	jsonAsConst: [],
	cacheDir: '.tevm',
	foundryProject: false,
	libs: [],
	remappings: {},
}

const absolutePathContext = join(__dirname, '..', '..', '..', '..')

describe('compileContractSync', () => {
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
		exists: vi.fn(),
	}

	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('should successfully compile a contract without errors', () => {
		expect(
			JSON.stringify(
				compileContractSync(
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

	it('should successfully compile a contract with AST included', () => {
		const result = compileContractSync(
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

	it('should successfully compile a contract with bytecode included', () => {
		const result = compileContractSync(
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

	it('should handle file read errors appropriately', () => {
		// Create a failing readFileSync that throws on certain paths
		const failingFao: FileAccessObject = {
			...fao,
			readFileSync: (filePath: string, encoding: BufferEncoding) => {
				if (filePath.includes('NonExistentFile.sol')) {
					throw new Error('File not found')
				}
				return fao.readFileSync(filePath, encoding)
			},
			existsSync: (filePath: string) => {
				if (filePath.includes('NonExistentFile.sol')) {
					return false
				}
				return existsSync(filePath)
			},
		}

		expect(() =>
			compileContractSync(
				'NonExistentFile.sol',
				join(__dirname, '..', 'fixtures', 'basic'),
				config,
				false,
				false,
				failingFao,
				mockLogger,
				require('solc'),
			),
		).toThrow()
	})

	it('should verify correct handling of compilation with different solc versions', () => {
		// Create a mock solc with additional properties to ensure they're used
		const mockSolc = {
			...require('solc'),
			version: () => 'Mock Solc Version',
			compile: vi.fn().mockImplementation(require('solc').compile),
		}

		const result = compileContractSync(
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

	it('should reject malformed Solidity with the real compiler', () => {
		const broken = {
			...fao,
			existsSync: (path: string) => path.endsWith('Broken.sol'),
			readFileSync: () => 'pragma solidity ^0.8.20; contract Broken { function f( }',
		}
		expect(() =>
			compileContractSync('./Broken.sol', __dirname, defaultConfig, false, false, broken, mockLogger, require('solc')),
		).toThrow('Compilation failed')
		expect(mockLogger.error).toHaveBeenCalled()
	})
})
