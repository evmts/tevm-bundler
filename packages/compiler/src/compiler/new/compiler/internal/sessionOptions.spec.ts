import type { Logger } from '@tevm/logger'
import { expect, it, vi } from 'vitest'
import type { CompileBaseOptions } from '../CompileBaseOptions.js'
import { defaults } from './defaults.js'
import { mergeOptions } from './mergeOptions.js'
import { validateBaseOptions } from './validateBaseOptions.js'
import { validateFiles } from './validateFiles.js'

const logger = { warn: vi.fn(), debug: vi.fn(), error: vi.fn() } as unknown as Logger
const sources = ['pragma solidity >=0.8.18 <0.8.24;', 'pragma solidity >=0.8.19 <0.8.22;']
const conflict = ['pragma solidity 0.8.20;', 'pragma solidity 0.8.21;']
it('takes the highest version in the intersection regardless of source order', () => {
	for (const batch of [sources, [...sources].reverse()])
		expect(validateBaseOptions(batch, {}, logger).solcVersion).toBe('0.8.21')
})
it('intersects alternative versions with another source’s lower bound', () => {
	const batch = ['pragma solidity 0.8.18 || 0.8.22;', 'pragma solidity >=0.8.20;']
	expect(validateBaseOptions(batch, {}, logger).solcVersion).toBe('0.8.22')
})
it('a conflicting batch is diagnosed as unsatisfiable independently of a provided pin', () => {
	expect(() => validateBaseOptions(conflict, { solcVersion: '0.8.20' }, logger)).toThrow(
		expect.objectContaining({
			meta: expect.objectContaining({ code: 'no_compatible_version' }),
		}),
	)
})
it('a permissive session with disjoint source versions falls back to the bundled default', () => {
	expect(validateBaseOptions(conflict, { throwOnVersionMismatch: false }, logger).solcVersion).toBe(
		defaults.solcVersion,
	)
})
it('a per-call strict policy can reject a permissive constructor pin', () => {
	const options = mergeOptions(
		{ solcVersion: '0.8.22', throwOnVersionMismatch: false },
		{ throwOnVersionMismatch: true },
	)
	expect(() => validateBaseOptions(sources, options, logger)).toThrow(
		expect.objectContaining({
			meta: expect.objectContaining({
				code: 'version_mismatch',
				providedVersion: '0.8.22',
				compatibleVersions: ['0.8.21', '0.8.20', '0.8.19'],
			}),
		}),
	)
})
it('changing the source language to Yul bypasses inherited Solidity pragma checks', () => {
	const options = mergeOptions({ language: 'Solidity', solcVersion: '0.8.20' }, { language: 'Yul' })
	expect(validateBaseOptions('// pragma solidity 0.8.19;\n{}', options, logger)).toMatchObject({
		language: 'Yul',
		solcVersion: '0.8.20',
	})
})
it('per-call link clearing survives validation without changing the next compile', () => {
	const settings: CompileBaseOptions = { libraries: { 'L.sol': { L: '0x01' } }, remappings: ['lib/=src/'] }
	const clear = mergeOptions(settings, { libraries: {}, remappings: [] })
	expect(validateBaseOptions(sources, clear, logger)).toMatchObject({ libraries: {}, remappings: [] })
	expect(validateBaseOptions(sources, mergeOptions(settings), logger)).toMatchObject(settings)
})
it('an intentionally empty contract output list survives both normalization steps', () => {
	const options = mergeOptions({ compilationOutput: ['abi'] }, { compilationOutput: [] })
	expect(validateBaseOptions(sources, options, logger).compilationOutput).toEqual([])
})
it('independent per-call optimizer plans do not share mutable nested Yul options', () => {
	const settings = { optimizer: { enabled: true, details: { yulDetails: { stackAllocation: true } } } }
	const first = mergeOptions(settings, { optimizer: { runs: 100 } })
	const second = mergeOptions(settings, { optimizer: { runs: 200 } })
	const details = first.optimizer?.details?.yulDetails
	if (!details) throw new Error('missing Yul options')
	details.stackAllocation = false
	expect(second.optimizer?.details?.yulDetails?.stackAllocation).toBe(true)
	expect(settings.optimizer.details.yulDetails.stackAllocation).toBe(true)
})
it('invalid path entries take precedence over mixed language validation', () => {
	const paths = ['first.sol', 'second.json', '   ']
	expect(() => validateFiles(paths, 'Solidity', logger)).toThrow(
		expect.objectContaining({
			meta: { code: 'invalid_path', filePaths: paths, invalidPath: '   ' },
		}),
	)
})
it('mixed extensions list distinct suffixes in encounter order before checking explicit language', () => {
	const paths = ['one.yul', 'two.sol', 'three.yul', 'four.json']
	expect(() => validateFiles(paths, 'Solidity', logger)).toThrow(
		expect.objectContaining({
			meta: { code: 'mixed_extensions', filePaths: paths, extensions: ['.yul', '.sol', '.json'] },
		}),
	)
})
it('an explicit AST request identifies the expected JSON suffix even for an unknown input extension', () => {
	expect(() => validateFiles(['unit.output'], 'SolidityAST', logger)).toThrow(
		expect.objectContaining({
			meta: { code: 'extension_mismatch', language: 'SolidityAST', extension: '.output', expectedExtension: '.json' },
		}),
	)
})
