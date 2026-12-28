import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readCacheSync } from './readCacheSync.js'
import { resolveModuleSync } from './resolveModuleSync.js'

// Setup all mocks first
vi.mock('./readCacheSync.js', () => ({
	readCacheSync: vi.fn(),
}))

vi.mock('@tevm/runtime', () => ({
	generateRuntime: vi.fn().mockReturnValue('// Mock code for runtime'),
}))

vi.mock('effect/Effect', () => ({
	runSync: vi.fn().mockReturnValue('export const Contract = {...}'),
}))

vi.mock('@tevm/compiler', () => ({
	resolveArtifactsSync: vi.fn(),
}))

// Define the mock functions after vi.mock calls
const resolveArtifactsSyncMock = vi.mocked(await import('@tevm/compiler')).resolveArtifactsSync
const generateRuntimeMock = vi.mocked(await import('@tevm/runtime')).generateRuntime
const runSyncMock = vi.mocked(await import('effect/Effect')).runSync

describe('resolveModuleSync', () => {
	// Test setup
	const mockLogger = {
		error: vi.fn(),
		warn: vi.fn(),
		info: vi.fn(),
		log: vi.fn(),
		debug: vi.fn(),
	}

	const mockConfig = {
		jsonAsConst: [],
		foundryProject: false,
		libs: [],
		remappings: {},
		cacheDir: '/tmp/cache',
		solc: {
			version: '0.8.17',
		},
	}

	const mockFao = {
		readFile: vi.fn(),
		readFileSync: vi.fn(),
		writeFile: vi.fn(),
		writeFileSync: vi.fn(),
		exists: vi.fn().mockReturnValue(true),
		existsSync: vi.fn().mockReturnValue(true),
		statSync: vi.fn(),
		stat: vi.fn(),
		mkdirSync: vi.fn(),
		mkdir: vi.fn(),
	}

	const mockSolc = {
		version: () => '0.8.17',
		semver: () => '0.8.17',
		license: () => 'MIT',
		lowlevel: {
			compileSingle: vi.fn(),
			compileMulti: vi.fn(),
			compileCallback: vi.fn(),
		},
		compile: vi.fn(),
		features: {
			legacySingleInput: false,
			multipleInputs: true,
			importCallback: true,
			nativeStandardJSON: true,
		},
		loadRemoteVersion: vi.fn(),
		setupMethods: vi.fn(),
	}

	const modulePath = '/path/to/module.sol'
	const basedir = '/path/to'
	const contractPackage = '@tevm/contract'

	const mockArtifacts = {
		solcInput: { sources: {} },
		solcOutput: { contracts: {} },
		asts: { 'Contract.sol': {} },
		artifacts: {
			Contract: {
				abi: [],
				userdoc: {
					methods: {},
					kind: 'user',
					version: 1,
				},
				evm: { deployedBytecode: { object: '0x123' } },
			},
		},
		modules: {},
	}

	const cache = {
		readArtifactsSync: vi.fn(),
		writeArtifactsSync: vi.fn(),
		readDtsSync: vi.fn(),
		writeDtsSync: vi.fn(),
		readMjsSync: vi.fn(),
		writeMjsSync: vi.fn(),
		// Add missing methods
		readArtifacts: vi.fn(),
		writeArtifacts: vi.fn(),
		readDts: vi.fn(),
		writeDts: vi.fn(),
		readMjs: vi.fn(),
		writeMjs: vi.fn(),
	}

	beforeEach(() => {
		vi.clearAllMocks()
		;(readCacheSync as any).mockReturnValue(undefined)
		generateRuntimeMock.mockReturnValue('// code generation result' as any)
		runSyncMock.mockReturnValue('export const Contract = {...}')
		resolveArtifactsSyncMock.mockReturnValue(mockArtifacts as any)
	})

	it('should use cached result when available', () => {
		const mockCachedResult = {
			solcInput: { sources: {} },
			solcOutput: { contracts: {} },
			asts: { 'Contract.sol': {} },
			artifacts: {
				Contract: { abi: [], evm: { deployedBytecode: { object: '0x123' } } },
			},
			modules: {},
		}
		;(readCacheSync as any).mockReturnValue(mockCachedResult)

		const result = resolveModuleSync(
			mockLogger,
			mockConfig,
			mockFao,
			mockSolc,
			modulePath,
			basedir,
			true,
			true,
			'mjs',
			cache,
			contractPackage,
		)

		// Should not call resolveArtifactsSync if cache hit
		expect(resolveArtifactsSyncMock).not.toHaveBeenCalled()
		expect(generateRuntimeMock).toHaveBeenCalled()
		expect(result).toBeDefined()
	})

	it('should resolve artifacts when no cache is available', () => {
		;(readCacheSync as any).mockReturnValue(undefined)

		const result = resolveModuleSync(
			mockLogger,
			mockConfig,
			mockFao,
			mockSolc,
			modulePath,
			basedir,
			true,
			true,
			'mjs',
			cache,
			contractPackage,
		)

		// Should call resolveArtifactsSync if no cache
		expect(resolveArtifactsSyncMock).toHaveBeenCalledWith(
			modulePath,
			basedir,
			mockLogger,
			mockConfig,
			true,
			true,
			mockFao,
			mockSolc,
		)
		expect(generateRuntimeMock).toHaveBeenCalled()
		expect(result).toBeDefined()
	})

	it.each(['writeArtifactsSync', 'writeMjsSync', 'writeDtsSync'] as const)(
		'returns compiled output when a cold %s fails',
		(method) => {
			cache[method].mockImplementationOnce(() => {
				throw new Error('read-only cache')
			})
			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				method === 'writeDtsSync' ? 'dts' : 'mjs',
				cache,
				contractPackage,
			)
			expect(result.code).toBe('export const Contract = {...}')
			expect(result.solcOutput).toBe(mockArtifacts.solcOutput)
			expect(mockLogger.error).toHaveBeenCalledWith(expect.stringContaining('read-only cache'))
			expect(mockLogger.error).toHaveBeenCalledTimes(1)
		},
	)

	it('should handle the case when no artifacts are present', () => {
		// Mock a case where artifacts are empty
		resolveArtifactsSyncMock.mockReturnValue({
			solcInput: { sources: {} },
			solcOutput: { contracts: {} },
			asts: {},
			artifacts: {}, // Empty artifacts
			modules: {},
		} as any)

		const result = resolveModuleSync(
			mockLogger,
			mockConfig,
			mockFao,
			mockSolc,
			modulePath,
			basedir,
			true,
			true,
			'mjs',
			cache,
			contractPackage,
		)

		// Should still return a result, but with empty code or an error comment
		expect(result.code).toContain('there were no artifacts')
	})

	it('should throw and log errors', () => {
		const mockError = new Error('Compilation failed')
		resolveArtifactsSyncMock.mockImplementation(() => {
			throw mockError
		})

		expect(() =>
			resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			),
		).toThrow()

		expect(mockLogger.error).toHaveBeenCalledWith(
			expect.stringContaining('there was an error in tevm plugin resolving .mjs'),
		)
		expect(mockLogger.error).toHaveBeenCalledWith(mockError)
	})

	it('should handle errors when generating runtime', () => {
		const mockError = new Error('Runtime generation failed')
		generateRuntimeMock.mockImplementation(() => {
			throw mockError
		})

		expect(() =>
			resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			),
		).toThrow()

		expect(mockLogger.error).toHaveBeenCalled()
	})

	describe('input validation and edge cases', () => {
		it('should handle empty module path', () => {
			const emptyModulePath = ''
			;(readCacheSync as any).mockReturnValue(undefined)

			// Mock artifacts for empty path to not throw an error
			resolveArtifactsSyncMock.mockReturnValue({
				solcInput: { sources: {} },
				solcOutput: { contracts: {} },
				asts: { 'Contract.sol': {} },
				artifacts: {
					Contract: { abi: [], evm: { deployedBytecode: { object: '0x123' } } },
				},
				modules: {},
			} as any)

			// Test with empty path
			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				emptyModulePath,
				basedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			)

			expect(resolveArtifactsSyncMock).toHaveBeenCalledWith(
				emptyModulePath,
				basedir,
				mockLogger,
				mockConfig,
				true,
				true,
				mockFao,
				mockSolc,
			)

			// Should return a valid result even with empty path
			expect(result).toBeDefined()
		})

		it('should handle undefined module path', () => {
			const undefinedModulePath = undefined

			expect(() =>
				resolveModuleSync(
					mockLogger,
					mockConfig,
					mockFao,
					mockSolc,
					undefinedModulePath as any,
					basedir,
					true,
					true,
					'mjs',
					cache,
					contractPackage,
				),
			).toThrow("Cannot read properties of undefined (reading 'startsWith')")

			expect(mockLogger.error).not.toHaveBeenCalled()
		})

		it('should handle invalid module types', () => {
			const invalidModuleType = 'invalid'
			const mockCachedResult = {
				solcInput: { sources: {} },
				solcOutput: { contracts: {} },
				asts: { 'Contract.sol': {} },
				artifacts: {
					Contract: { abi: [], evm: { deployedBytecode: { object: '0x123' } } },
				},
				modules: {},
			}
			;(readCacheSync as any).mockReturnValue(mockCachedResult)
			runSyncMock.mockReturnValue('export const Contract = {...}')

			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				invalidModuleType as any,
				cache,
				contractPackage,
			)

			expect(generateRuntimeMock).toHaveBeenCalledWith(
				mockCachedResult.artifacts,
				invalidModuleType,
				true,
				contractPackage,
			)
			expect(result.code).toBe('export const Contract = {...}')
			// Only the dts and mjs formats have a generated file to refresh on a warm hit
			expect(cache.writeDtsSync).not.toHaveBeenCalled()
			expect(cache.writeMjsSync).not.toHaveBeenCalled()
		})

		it('should compile with resolveArtifactsSync when the cache misses', () => {
			// readCacheSync reports a failed read as a miss. Its own spec covers the logged error.
			;(readCacheSync as any).mockReturnValue(undefined)

			// Mock successful artifact resolution as fallback
			resolveArtifactsSyncMock.mockReturnValue(mockArtifacts as any)

			// Execute the function
			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			)

			expect(resolveArtifactsSyncMock).toHaveBeenCalledOnce()
			expect(generateRuntimeMock).toHaveBeenCalledWith(mockArtifacts.artifacts, 'mjs', true, contractPackage)
			expect(result.solcOutput).toBe(mockArtifacts.solcOutput)
			expect(result.code).toBe('export const Contract = {...}')
		})

		it('should handle non-Error objects thrown from resolveArtifactsSync', () => {
			const nonErrorObject = { message: 'This is not an Error instance' }
			resolveArtifactsSyncMock.mockImplementation(() => {
				throw nonErrorObject
			})

			expect(() =>
				resolveModuleSync(
					mockLogger,
					mockConfig,
					mockFao,
					mockSolc,
					modulePath,
					basedir,
					true,
					true,
					'mjs',
					cache,
					contractPackage,
				),
			).toThrow()

			expect(mockLogger.error).toHaveBeenCalled()
		})

		it('should handle malformed artifacts structure', () => {
			// Mock malformed artifacts that are missing key properties
			resolveArtifactsSyncMock.mockReturnValue({
				// Missing important fields
				solcInput: { sources: {} },
				// No solcOutput, artifacts, or asts
			} as any)

			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				basedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			)

			// Should still return a result, but likely with an error comment
			expect(result.code).toContain('there were no artifacts')
		})

		it('should handle empty basedir', () => {
			const emptyBasedir = ''

			const result = resolveModuleSync(
				mockLogger,
				mockConfig,
				mockFao,
				mockSolc,
				modulePath,
				emptyBasedir,
				true,
				true,
				'mjs',
				cache,
				contractPackage,
			)

			expect(resolveArtifactsSyncMock).toHaveBeenCalledWith(
				modulePath,
				emptyBasedir,
				mockLogger,
				mockConfig,
				true,
				true,
				mockFao,
				mockSolc,
			)
			expect(result).toBeDefined()
		})
	})
})
