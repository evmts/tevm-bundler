import { describe, expect, it } from 'vitest'
import { createMockFileAccessObject, createMockLogger, createMockSolc, SIMPLE_CONTRACT } from './testing-utils.js'

describe('testing-utils', () => {
	describe('createMockFileAccessObject', () => {
		it('should create a mock file access object', async () => {
			const fileMap = {
				'/path/to/file': 'file content',
				'/another/path': 'another content',
			}
			const fao = createMockFileAccessObject(fileMap)

			// Test readFile
			expect(await fao.readFile('/path/to/file')).toBe('file content')
			expect(await fao.readFile('/non/existent')).toBe('')

			// Test readFileSync
			expect(fao.readFileSync('/path/to/file')).toBe('file content')
			expect(fao.readFileSync('/non/existent')).toBe('')

			// Test exists
			expect(await fao.exists('/path/to/file')).toBe(true)
			expect(await fao.exists('/non/existent')).toBe(false)

			// Test existsSync
			expect(fao.existsSync('/path/to/file')).toBe(true)
			expect(fao.existsSync('/non/existent')).toBe(false)
		})

		it('should work with empty file map', async () => {
			const fao = createMockFileAccessObject()
			expect(await fao.readFile('/any/path')).toBe('')
			expect(fao.readFileSync('/any/path')).toBe('')
			expect(await fao.exists('/any/path')).toBe(false)
			expect(fao.existsSync('/any/path')).toBe(false)
		})
	})

	describe('createMockLogger', () => {
		it('should create a mock logger with appropriate methods', () => {
			const logger = createMockLogger()
			expect(logger.error).toBeTypeOf('function')
			expect(logger.warn).toBeTypeOf('function')
			expect(logger.info).toBeTypeOf('function')
			expect(logger.log).toBeTypeOf('function')

			// Call methods to ensure they don't throw
			logger.error('test error')
			logger.warn('test warning')
			logger.info('test info')
			logger.log('test log')
		})
	})

	describe('SIMPLE_CONTRACT', () => {
		it('should contain a valid Solidity contract', () => {
			expect(SIMPLE_CONTRACT).toContain('pragma solidity')
			expect(SIMPLE_CONTRACT).toContain('contract SimpleContract')
			expect(SIMPLE_CONTRACT).toContain('function setValue')
			expect(SIMPLE_CONTRACT).toContain('function getValue')
		})
	})

	describe('createMockSolc', () => {
		it('should create a mock solc compiler with compile method', () => {
			const mockOutputs = { contracts: { 'file.sol': { Contract: { abi: [] } } } }
			const solc = createMockSolc(mockOutputs)

			expect(solc.compile).toBeTypeOf('function')
			expect(solc.compile()).toBe(mockOutputs)
		})

		it('should work with default empty outputs', () => {
			const solc = createMockSolc()
			expect(solc.compile()).toEqual({})
		})
	})
})

describe('createMockFileAccessObject live file map', () => {
	it('should reflect paths added, updated and deleted after creation', async () => {
		const path = '/added.sol'
		const fileMap: Record<string, string> = { '/original.sol': 'original content' }
		const fao = createMockFileAccessObject(fileMap)

		// Not mapped yet
		expect(await fao.readFile(path)).toBe('')
		expect(fao.readFileSync(path)).toBe('')
		expect(await fao.exists(path)).toBe(false)
		expect(fao.existsSync(path)).toBe(false)

		// Added after creation
		fileMap[path] = 'added content'
		expect(await fao.readFile(path)).toBe('added content')
		expect(fao.readFileSync(path)).toBe('added content')
		expect(await fao.exists(path)).toBe(true)
		expect(fao.existsSync(path)).toBe(true)

		// Updated after creation
		fileMap[path] = 'updated content'
		expect(await fao.readFile(path)).toBe('updated content')
		expect(fao.readFileSync(path)).toBe('updated content')

		// Deleted after creation
		expect(Reflect.deleteProperty(fileMap, path)).toBe(true)
		expect(await fao.readFile(path)).toBe('')
		expect(fao.readFileSync(path)).toBe('')
		expect(await fao.exists(path)).toBe(false)
		expect(fao.existsSync(path)).toBe(false)

		// Untouched paths are unaffected
		expect(await fao.readFile('/original.sol')).toBe('original content')
		expect(fao.readFileSync('/original.sol')).toBe('original content')
		expect(await fao.exists('/original.sol')).toBe(true)
		expect(fao.existsSync('/original.sol')).toBe(true)
	})
})

describe('createMockFileAccessObject empty files', () => {
	it('should distinguish an existing empty file from a missing file', async () => {
		const fao = createMockFileAccessObject({ '/empty.sol': '' })

		// Both paths read as an empty string
		expect(await fao.readFile('/empty.sol')).toBe('')
		expect(fao.readFileSync('/empty.sol')).toBe('')
		expect(await fao.readFile('/missing.sol')).toBe('')
		expect(fao.readFileSync('/missing.sol')).toBe('')

		// Only the mapped path exists
		expect(await fao.exists('/empty.sol')).toBe(true)
		expect(fao.existsSync('/empty.sol')).toBe(true)
		expect(await fao.exists('/missing.sol')).toBe(false)
		expect(fao.existsSync('/missing.sol')).toBe(false)
	})
})
