import type { Logger } from '@tevm/logger'
import type { SourceUnit } from 'solc-typed-ast'
import { describe, expect, it, vi } from 'vitest'
import type { CompileSourceWithShadowOptions } from '../CompileSourceWithShadowOptions.js'
import { instrumentAst } from './instrumentAst.js'
import { validateShadowOptions } from './validateShadowOptions.js'

const unit = (absolutePath: string, ...names: string[]) =>
	({ absolutePath, vContracts: names.map((name) => ({ name })) }) as unknown as SourceUnit
const left = unit('a/Vault.sol', 'Vault', 'Receipt')
const right = unit('b/Vault.sol', 'Vault', 'Share')
const types = unit('Types.sol')
const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as Logger
function choose(options: CompileSourceWithShadowOptions, sources = [left, types, right]) {
	return validateShadowOptions(sources, options, 'Solidity', logger)
}
function failure(options: CompileSourceWithShadowOptions, meta: Record<string, unknown>, sources?: SourceUnit[]) {
	expect(() => choose(options, sources)).toThrow(expect.objectContaining({ name: 'ShadowValidationError', meta }))
}
describe('shadow target disambiguation', () => {
	it('reports only the files containing a duplicate contract name', () => {
		failure(
			{ injectIntoContractName: 'Vault' },
			{
				code: 'ambiguous_contract_name',
				providedName: 'Vault',
				matchingFiles: [left.absolutePath, right.absolutePath],
			},
		)
	})
	it('lists all files searched when a name-only lookup fails', () => {
		failure(
			{ injectIntoContractName: 'Missing' },
			{
				code: 'contract_not_found',
				providedName: 'Missing',
				searchedFiles: [left.absolutePath, types.absolutePath, right.absolutePath],
			},
		)
	})
	it('explicit path resolves duplicate names even after source order changes', () => {
		expect(
			choose({ injectIntoContractPath: left.absolutePath, injectIntoContractName: 'Vault' }, [right, left]),
		).toMatchObject({ injectIntoContractName: 'Vault', injectIntoContractPath: left.absolutePath })
	})
	it('a missing local contract never redirects to a different source', () => {
		failure(
			{ injectIntoContractPath: left.absolutePath, injectIntoContractName: 'Share' },
			{
				code: 'contract_not_found',
				providedName: 'Share',
				filePath: left.absolutePath,
				availableNames: ['Vault', 'Receipt'],
			},
		)
	})
	it('a single file miss lists local names rather than a cross-file search', () => {
		failure(
			{ injectIntoContractName: 'vault' },
			{
				code: 'contract_not_found',
				providedName: 'vault',
				filePath: left.absolutePath,
				availableNames: ['Vault', 'Receipt'],
			},
			[left],
		)
	})
	it('a unique name can select the second contract in a noninitial file', () => {
		expect(choose({ injectIntoContractName: 'Share' })).toMatchObject({
			injectIntoContractPath: right.absolutePath,
			injectIntoContractName: 'Share',
		})
	})
	it('a basename cannot resolve an explicitly qualified source', () => {
		failure(
			{ injectIntoContractPath: 'Vault.sol', injectIntoContractName: 'Receipt' },
			{
				code: 'invalid_inject_path',
				providedPath: 'Vault.sol',
				sourceFilePaths: [left.absolutePath, types.absolutePath, right.absolutePath],
			},
		)
	})
	it('a path-only ambiguity lists names only in that file', () => {
		failure(
			{ injectIntoContractPath: right.absolutePath },
			{ code: 'missing_inject_name', sourceContractNames: ['Vault', 'Share'] },
		)
	})
	it('a type-only file reports no declarations before looking up a requested name', () => {
		failure(
			{ injectIntoContractPath: types.absolutePath, injectIntoContractName: 'Receipt' },
			{ code: 'missing_contracts' },
		)
	})
	it('a matching single declaration needs no explicit name despite unrelated multi-contract files', () => {
		const target = unit('Chosen.sol', 'Singleton')
		expect(choose({ injectIntoContractPath: target.absolutePath }, [left, target, right])).toMatchObject({
			injectIntoContractName: 'Singleton',
		})
	})
	it('empty sources take precedence over a missing requested target', () => {
		failure({ injectIntoContractName: 'Receipt' }, { code: 'missing_contract_files' }, [])
	})
	it('name resolution preserves explicit merge strategy and shadow language', () => {
		expect(
			choose({ injectIntoContractName: 'Receipt', shadowMergeStrategy: 'replace', shadowLanguage: 'Yul' }),
		).toMatchObject({ shadowMergeStrategy: 'replace', shadowLanguage: 'Yul', sourceLanguage: 'Solidity' })
	})
})

function fixture() {
	const debug = vi.fn()
	const contract = {
		name: 'Receipt',
		vFunctions: [
			{ name: 'read', visibility: 'private', virtual: false },
			{ name: 'read', visibility: 'internal', virtual: true },
			{ name: 'send', visibility: 'external', virtual: false },
		],
		vStateVariables: [
			{ name: 'balance', visibility: 'private' },
			{ name: 'total', visibility: 'public' },
		],
	}
	const ast = { vContracts: [contract] } as unknown as SourceUnit
	const apply = (options: Parameters<typeof instrumentAst>[1]) =>
		instrumentAst(ast, options, { debug } as unknown as Logger)
	return { contract, apply, debug }
}
describe('incremental AST instrumentation', () => {
	it('overloads are independently exposed without losing existing virtual flags', () => {
		const { contract, apply } = fixture()
		apply({ exposeInternalFunctions: true })
		expect(contract.vFunctions.map((f) => [f.visibility, f.virtual])).toEqual([
			['public', false],
			['public', true],
			['external', false],
		])
	})
	it('exposure diagnostics preserve original visibility for each overload', () => {
		const { apply, debug } = fixture()
		apply({ exposeInternalFunctions: true })
		expect(debug.mock.calls.map(([details]) => details)).toEqual([
			{ function: 'read', contract: 'Receipt', previousVisibility: 'private' },
			{ function: 'read', contract: 'Receipt', previousVisibility: 'internal' },
		])
	})
	it('repeated exposure does not announce already public declarations', () => {
		const { apply, debug } = fixture()
		const options = { exposeInternalFunctions: true, exposeInternalVariables: true }
		apply(options)
		expect(debug).toHaveBeenCalledTimes(3)
		debug.mockClear()
		apply(options)
		expect(debug).not.toHaveBeenCalled()
	})
	it('variable exposure logs only mutated fields and leaves methods private', () => {
		const { contract, apply, debug } = fixture()
		apply({ exposeInternalVariables: true })
		expect(contract.vFunctions[0]?.visibility).toBe('private')
		expect(debug.mock.calls.map(([details]) => details)).toEqual([
			{ variable: 'balance', contract: 'Receipt', previousVisibility: 'private' },
		])
	})
	it('virtualization can run after visibility changes without reporting them twice', () => {
		const { apply, contract, debug } = fixture()
		apply({ exposeInternalFunctions: true })
		debug.mockClear()
		apply({ markFunctionsAsVirtual: true })
		expect(contract.vFunctions.every((f) => f.virtual)).toBe(true)
		expect(contract.vFunctions[0]?.visibility).toBe('public')
		expect(debug).not.toHaveBeenCalled()
	})
	it('independent function and variable passes commute', () => {
		const first = fixture()
		const second = fixture()
		first.apply({ exposeInternalVariables: true })
		first.apply({ exposeInternalFunctions: true })
		second.apply({ exposeInternalFunctions: true })
		second.apply({ exposeInternalVariables: true })
		expect(first.contract).toEqual(second.contract)
	})
})
