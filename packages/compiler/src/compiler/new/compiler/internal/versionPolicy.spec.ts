import { createLogger } from '@tevm/logger'
import { describe, expect, it, vi } from 'vitest'
import { VersionResolutionError } from './errors.js'
import { validateBaseOptions } from './validateBaseOptions.js'

const logger = createLogger({ name: 'test', level: 'error' })

describe.each([
	['older than minimum', '^0.8.20', '0.8.19'],
	['newer than maximum', '<0.8.20', '0.8.20'],
	['between alternatives', '0.8.18 || 0.8.22', '0.8.20'],
] as const)('%s', (_, range, solcVersion) => {
	const source = `pragma solidity ${range}; contract Box {}`
	it.each([true, undefined])(
		'rejects the incompatible pin when throwOnVersionMismatch is %s',
		(throwOnVersionMismatch) => {
			expect(() => validateBaseOptions(source, { solcVersion, throwOnVersionMismatch }, logger)).toThrow(
				VersionResolutionError,
			)
		},
	)
	it('warns and keeps the pin when explicitly allowed', () => {
		const warn = vi.spyOn(logger, 'warn')
		try {
			expect(validateBaseOptions(source, { solcVersion, throwOnVersionMismatch: false }, logger).solcVersion).toBe(
				solcVersion,
			)
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not compatible'))
		} finally {
			warn.mockRestore()
		}
	})
})

it('accepts non-latest releases that satisfy every supplied source', () => {
	const sources = ['pragma solidity ^0.8.19;', 'pragma solidity >=0.8.20 <0.8.29;']
	expect(validateBaseOptions(sources, { solcVersion: '0.8.20' }, logger).solcVersion).toBe('0.8.20')
	expect(() => validateBaseOptions(sources, { solcVersion: '0.8.19' }, logger)).toThrow(VersionResolutionError)
})
