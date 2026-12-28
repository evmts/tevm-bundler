import type { Logger } from '@tevm/logger'
import type { Solc } from '@tevm/solc'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SolcError } from './errors.js'
import { clearSolcCache, getSolc } from './getSolc.js'

vi.mock('@tevm/solc', () => ({
	createSolc: vi.fn(),
}))

const { createSolc } = await import('@tevm/solc')
const mockCreateSolc = vi.mocked(createSolc)

describe('getSolc', () => {
	const mockLogger = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	} as unknown as Logger

	beforeEach(() => {
		vi.clearAllMocks()
		clearSolcCache()
	})

	describe('successful solc loading', () => {
		it('should load solc instance for valid version', async () => {
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValue(mockSolc)

			const version = '0.8.28'
			const result = await getSolc(version, mockLogger)

			expect(result).toBe(mockSolc)
			expect(result.compile).toBeDefined()
			expect(typeof result.compile).toBe('function')
			expect(mockLogger.debug).toHaveBeenCalledWith('Successfully loaded solc instance for version 0.8.28')
		})

		it('should share one in-flight load for concurrent callers', async () => {
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValue(mockSolc)

			const [first, second] = await Promise.all([getSolc('0.8.28', mockLogger), getSolc('0.8.28', mockLogger)])

			expect(first).toBe(mockSolc)
			expect(second).toBe(mockSolc)
			expect(mockCreateSolc).toHaveBeenCalledTimes(1)
		})

		it('should reuse a resolved instance for later callers', async () => {
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValue(mockSolc)

			await getSolc('0.8.28', mockLogger)
			const result = await getSolc('0.8.28', mockLogger)

			expect(result).toBe(mockSolc)
			expect(mockCreateSolc).toHaveBeenCalledTimes(1)
		})

		it('should load different versions', async () => {
			const mockSolc1 = { compile: vi.fn() } as unknown as Solc
			const mockSolc2 = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValueOnce(mockSolc1)
			mockCreateSolc.mockResolvedValueOnce(mockSolc2)

			const version1 = '0.8.28'
			const version2 = '0.8.20'

			const result1 = await getSolc(version1, mockLogger)
			const result2 = await getSolc(version2, mockLogger)

			expect(result1).toBe(mockSolc1)
			expect(result2).toBe(mockSolc2)
			expect(mockLogger.debug).toHaveBeenCalledWith('Successfully loaded solc instance for version 0.8.28')
			expect(mockLogger.debug).toHaveBeenCalledWith('Successfully loaded solc instance for version 0.8.20')
		})

		it('should not call error logger on success', async () => {
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValue(mockSolc)

			const version = '0.8.28'
			await getSolc(version, mockLogger)

			expect(mockLogger.error).not.toHaveBeenCalled()
		})
	})

	describe('error handling', () => {
		it('preserves the cause and version and logs the failed load once', async () => {
			const cause = new Error('Network error')
			mockCreateSolc.mockRejectedValueOnce(cause)
			const version = '99.99.99'
			const message = 'Failed to load solc instance for version 99.99.99'

			// @ts-expect-error - exercise an unsupported version
			const load = getSolc(version, mockLogger)
			await expect(load).rejects.toBeInstanceOf(SolcError)
			await expect(load).rejects.toMatchObject({
				name: 'SolcError',
				_tag: 'SolcError',
				message,
				meta: { code: 'instantiation_failed', version },
			})
			await expect(load.catch((error: SolcError) => error.cause)).resolves.toBe(cause)
			expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith(message)
			expect(mockLogger.debug).not.toHaveBeenCalled()
		})

		it('shares an in-flight download across callers requesting the same version', async () => {
			const pending = Promise.withResolvers<Solc>()
			const solc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockReturnValueOnce(pending.promise)

			const first = getSolc('0.8.28', mockLogger)
			const second = getSolc('0.8.28', mockLogger)
			pending.resolve(solc)

			expect(await first).toBe(solc)
			expect(await second).toBe(solc)
			expect(mockCreateSolc).toHaveBeenCalledExactlyOnceWith('0.8.28')
		})

		it('should retry after a failed load', async () => {
			const originalError = new Error('Network error')
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockRejectedValueOnce(originalError).mockResolvedValueOnce(mockSolc)

			await expect(getSolc('0.8.28', mockLogger)).rejects.toThrow(SolcError)
			await expect(getSolc('0.8.28', mockLogger)).resolves.toBe(mockSolc)

			expect(mockCreateSolc).toHaveBeenCalledTimes(2)
		})

		it('should not let an obsolete failure evict a newer load', async () => {
			const originalError = new Error('Network error')
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			const rejectFirst = Promise.withResolvers<Solc>()
			mockCreateSolc.mockReturnValueOnce(rejectFirst.promise).mockResolvedValueOnce(mockSolc)

			const obsoleteLoad = getSolc('0.8.28', mockLogger)
			clearSolcCache()
			await expect(getSolc('0.8.28', mockLogger)).resolves.toBe(mockSolc)
			rejectFirst.reject(originalError)
			await expect(obsoleteLoad).rejects.toThrow(SolcError)
			await expect(getSolc('0.8.28', mockLogger)).resolves.toBe(mockSolc)

			expect(mockCreateSolc).toHaveBeenCalledTimes(2)
		})
	})

	describe('logger interaction', () => {
		it('should use provided logger for debug logging', async () => {
			const mockSolc = { compile: vi.fn() } as unknown as Solc
			mockCreateSolc.mockResolvedValue(mockSolc)

			const customLogger = {
				debug: vi.fn(),
				info: vi.fn(),
				warn: vi.fn(),
				error: vi.fn(),
			} as unknown as Logger

			const version = '0.8.28'
			await getSolc(version, customLogger)

			expect(customLogger.debug).toHaveBeenCalledWith('Successfully loaded solc instance for version 0.8.28')
			expect(mockLogger.debug).not.toHaveBeenCalled()
		})

		it('should use provided logger for error logging', async () => {
			const originalError = new Error('Network error')
			mockCreateSolc.mockRejectedValue(originalError)

			const customLogger = {
				debug: vi.fn(),
				info: vi.fn(),
				warn: vi.fn(),
				error: vi.fn(),
			} as unknown as Logger

			const version = '99.99.99'

			// @ts-expect-error - exercise an unsupported version
			await expect(getSolc(version, customLogger)).rejects.toThrow(SolcError)

			expect(customLogger.error).toHaveBeenCalledWith('Failed to load solc instance for version 99.99.99')
			expect(mockLogger.error).not.toHaveBeenCalled()
		})
	})
})
