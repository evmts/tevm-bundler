import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { describe, expect, it, vi } from 'vitest'
import { compileContract } from './compileContracts.js'
import { compileContractSync } from './compileContractsSync.js'

const source =
	'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Box { function read() public pure returns (uint256) { return 42; } }'
const files = {
	readFileSync: () => source,
	readFile: async () => source,
	existsSync: () => true,
	exists: async () => true,
}
const info = { severity: 'info', type: 'Info', component: 'general', message: 'Compiler note' }
const warning = { ...info, severity: 'warning', type: 'Warning', message: 'Warning' }
const error = { ...info, severity: 'error', type: 'ParserError', message: 'Invalid syntax' }

describe.each([compileContract, compileContractSync])('compiler diagnostic severity', (compile) => {
	const run = async (diagnostics: (typeof info)[]) => {
		const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() }
		const compiler = {
			compile(input: string) {
				// Retain real artifacts and vary only the standard JSON diagnostics.
				const result = JSON.parse(solc.compile(input))
				expect(result.errors ?? []).toEqual([])
				return JSON.stringify({ ...result, errors: diagnostics })
			},
		}
		const result = await compile('./Box.sol', __dirname, defaultConfig, false, true, files, logger, compiler)
		return { result, logger }
	}

	it.each([
		{ label: 'info', diagnostics: [info], warned: false },
		{ label: 'warning and info', diagnostics: [warning, info], warned: true },
		{ label: 'warning with a different type', diagnostics: [{ ...warning, type: 'OtherWarning' }], warned: true },
	])('retains compiled artifacts with $label', async ({ diagnostics, warned }) => {
		const { result, logger } = await run(diagnostics)
		expect(result.artifacts?.['Box']?.evm?.bytecode?.object).toMatch(/^[a-f0-9]+$/i)
		expect(result.solcOutput?.errors).toEqual(diagnostics)
		expect(logger.error).not.toHaveBeenCalled()
		expect(logger.warn.mock.calls.length > 0).toBe(warned)
	})

	it('still fails if an error occurs alongside nonfatal diagnostics', async () => {
		await expect(run([info, warning, error])).rejects.toThrow('Compilation failed')
	})

	it('rejects an error even when its type is Warning', async () => {
		await expect(run([{ ...error, type: 'Warning' }])).rejects.toThrow('Compilation failed')
	})
})
