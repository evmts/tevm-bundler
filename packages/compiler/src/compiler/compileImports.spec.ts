import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultConfig } from '@tevm/config'
import { describe, expect, it, vi } from 'vitest'
import remappings from '../fixtures/withremappings/remappings.json' with { type: 'json' }
import { compileContract } from './compileContracts.js'
import { compileContractSync } from './compileContractsSync.js'

const files = { existsSync, readFile, readFileSync, exists: async (path: string) => existsSync(path) }
const solc = require('solc')

describe.each([
	{ mode: 'async', compile: compileContract },
	{ mode: 'sync', compile: compileContractSync },
])('$mode compilation', ({ compile }) => {
	it.each(['withlib', 'withremappings'])('compiles the inherited ABI using %s', async (fixture) => {
		const root = join(__dirname, '..', 'fixtures', fixture)
		const config = {
			...defaultConfig,
			libs: fixture === 'withlib' ? [join(root, 'lib')] : [],
			remappings: fixture === 'withremappings' ? { 'bylib/': join(root, remappings.bylib, '/') } : {},
		}
		const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() }
		const result = await compile('./Contract.sol', root, config, false, false, files, logger, solc)

		expect(Object.keys(result.modules).sort()).toEqual([
			join(root, 'Contract.sol').replaceAll('\\', '/'),
			join(root, 'lib', 'mylib', 'BaseContract.sol').replaceAll('\\', '/'),
		])
		expect(result.artifacts?.['DerivedContract']?.abi).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'function', name: 'setValue' }),
				expect.objectContaining({ type: 'function', name: 'setName' }),
			]),
		)
		expect(logger.error).not.toHaveBeenCalled()
	})

	it('reports actual compiler warnings without discarding artifacts', async () => {
		const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() }
		// The missing SPDX license triggers a warning in solc.
		const source = 'pragma solidity ^0.8.20; contract Unlicensed {}'
		const result = await compile(
			'./Unlicensed.sol',
			__dirname,
			defaultConfig,
			false,
			false,
			{
				exists: async (path: string) => path.endsWith('Unlicensed.sol'),
				existsSync: (path: string) => path.endsWith('Unlicensed.sol'),
				readFile: async () => source,
				readFileSync: () => source,
			},
			logger,
			solc,
		)

		expect(result.artifacts?.['Unlicensed']?.abi).toEqual([])
		expect(logger.error).not.toHaveBeenCalled()
		expect(logger.warn.mock.calls.flat()).toContainEqual(
			expect.arrayContaining([
				expect.objectContaining({ severity: 'warning', message: expect.stringContaining('SPDX') }),
			]),
		)
	})
})
