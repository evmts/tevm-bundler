import { defaultConfig } from '@tevm/config'
import { expect, it, vi } from 'vitest'
import { resolveArtifacts } from '../resolveArtifacts.js'
import { resolveArtifactsSync } from '../resolveArtifactsSync.js'

const root = '/compiler-projection'
const entry = root + '/Vault.sol'
const dependency = root + '/Types.sol'
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Vault {}'
const abi = [{ type: 'receive', stateMutability: 'payable' }]
const userdoc = { methods: { 'read()': { notice: 'Read a value' } } }
const evm = { bytecode: { object: '00ff' }, deployedBytecode: { object: '00' } }
const raw = {
	abi,
	userdoc,
	evm,
	metadata: 'raw metadata',
	devdoc: { details: 'internal' },
	storageLayout: { storage: [] },
}
const output = { contracts: { [entry]: { Vault: raw } } }
const info = { severity: 'info', message: 'note' }
const warning = { severity: 'warning', message: 'warning' }
const fatal = { severity: 'error', message: 'error' }
function setup(response: unknown = output) {
	const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), log: vi.fn() }
	const files = {
		exists: vi.fn(async (path: string) => path === entry),
		existsSync: vi.fn((path: string) => path === entry),
		readFile: vi.fn(async () => source),
		readFileSync: vi.fn(() => source),
	}
	const compiler = { compile: vi.fn((_json: string) => response) }
	const sync = (ast = false, code = true) =>
		resolveArtifactsSync(entry, root, logger, defaultConfig, ast, code, files, compiler)
	const asyncRun = (ast = false, code = true) =>
		resolveArtifacts(entry, root, logger, defaultConfig, ast, code, files, compiler)
	return { sync, asyncRun, logger, compiler, files }
}

it('publishes only the bundler artifact schema but retains raw fields for tooling', () => {
	const result = setup().sync()
	expect(result.artifacts['Vault']).toStrictEqual({ contractName: 'Vault', abi, userdoc, evm })
	expect(result.solcOutput).toStrictEqual(output)
})
it('uses the map key for contract identity even if backend metadata disagrees', async () => {
	const result = await setup({ contracts: { [entry]: { Alias: { ...raw, contractName: 'Wrong' } } } }).asyncRun()
	expect(result.artifacts['Alias']?.contractName).toBe('Alias')
})
it('an imported file cannot supply missing entry artifacts', () => {
	const { sync } = setup({ contracts: { [dependency]: { Vault: raw } }, sources: { [dependency]: { id: 0 } } })
	expect(() => sync()).toThrow('Compilation failed')
})
it('source-only entries remain empty even with a same-name contract in another file', async () => {
	const { asyncRun } = setup({ contracts: { [dependency]: { Vault: raw } }, sources: { [entry]: { id: 0 } } })
	expect((await asyncRun()).artifacts).toEqual({})
})
it('an explicit empty entry contract map needs no source record', () => {
	expect(setup({ contracts: { [entry]: {} } }).sync().artifacts).toEqual({})
})
it('contracts-only responses produce an empty requested AST map', () => {
	expect(setup().sync(true).asts).toEqual({})
})
it('unrequested ASTs remain accessible through raw output only', async () => {
	const response = { ...output, sources: { [entry]: { id: 0, ast: { nodeType: 'SourceUnit' } } } }
	const result = await setup(response).asyncRun()
	expect(result.asts).toBeUndefined()
	expect(result.solcOutput?.sources).toEqual(response.sources)
})
it('AST lookup uses source paths instead of numeric ids or contract names', () => {
	const sources = { [dependency]: { id: 7, ast: { id: 1 } }, [entry]: { id: 2, ast: { id: 8 } } }
	expect(setup({ ...output, sources }).sync(true).asts).toEqual({ [entry]: { id: 8 }, [dependency]: { id: 1 } })
})
it('missing optional contract fields remain absent values without fabricated defaults', async () => {
	const result = await setup({ contracts: { [entry]: { Empty: { abi: [] } } } }).asyncRun(false, false)
	expect(result.artifacts['Empty']).toStrictEqual({
		abi: [],
		contractName: 'Empty',
		userdoc: undefined,
		evm: undefined,
	})
})
it('sync and async adapters preserve exactly the same compiler request and raw response', async () => {
	const { sync, asyncRun, compiler } = setup(JSON.stringify(output))
	const first = sync(true)
	const second = await asyncRun(true)
	expect(compiler.compile.mock.calls[0]).toEqual(compiler.compile.mock.calls[1])
	expect(second.solcInput).toStrictEqual(first.solcInput)
	expect(second.solcOutput).toStrictEqual(first.solcOutput)
})
it('the asynchronous entry read never requires synchronous file adapters', async () => {
	const { asyncRun, files } = setup()
	await asyncRun()
	expect(files.readFile).toHaveBeenCalledWith(entry, 'utf8')
	expect(files.readFileSync).not.toHaveBeenCalled()
	expect(files.existsSync).not.toHaveBeenCalled()
})
it('synchronous resolution stays independent from promise-based entry reads', () => {
	const { sync, files } = setup()
	sync()
	expect(files.readFileSync).toHaveBeenCalledWith(entry, 'utf8')
	expect(files.readFile).not.toHaveBeenCalled()
	expect(files.exists).not.toHaveBeenCalled()
})
it('missing entry content prevents compiler invocation even after resolution succeeds', async () => {
	const { asyncRun, files, compiler } = setup()
	files.readFile.mockImplementation(async () => {
		throw new Error('entry removed')
	})
	await expect(asyncRun()).rejects.toThrow('entry removed')
	expect(compiler.compile).not.toHaveBeenCalled()
})
it('warning batches omit notes without losing diagnostic order', async () => {
	const other = { ...warning, message: 'second' }
	const { asyncRun, logger } = setup({ ...output, errors: [warning, info, other] })
	await asyncRun()
	expect(logger.warn.mock.calls.flat()).toContainEqual([warning, other])
})
it('a fatal batch is logged as a whole without a second warning notification', () => {
	const errors = [warning, fatal, info]
	const { sync, logger } = setup({ ...output, errors })
	expect(() => sync()).toThrow('Compilation failed')
	expect(logger.error.mock.calls.flat()).toContainEqual(errors)
	expect(logger.warn).not.toHaveBeenCalled()
})
it('an unknown severity cannot silently publish partial artifacts', async () => {
	const { asyncRun, logger } = setup({ ...output, errors: [{ ...fatal, severity: 'fatal' }] })
	await expect(asyncRun()).rejects.toThrow('Compilation failed')
	expect(logger.error).toHaveBeenCalled()
})
it('a successful map fallback logs only warnings from the final pass', async () => {
	const { compiler, logger, asyncRun } = setup({ ...output, errors: [warning] })
	compiler.compile.mockReturnValueOnce({
		errors: [{ severity: 'error', type: 'CompilerError', message: 'Stack too deep' }],
	})
	const result = await asyncRun(true, false)
	expect(result.solcOutput?.errors).toEqual([warning])
	expect(logger.error).not.toHaveBeenCalled()
	expect(logger.warn.mock.calls.flat()).toContainEqual([warning])
})
it('compilation backend exceptions propagate without a spurious missing-artifact log', () => {
	const { sync, compiler, logger } = setup()
	compiler.compile.mockImplementation(() => {
		throw new Error('backend unavailable')
	})
	expect(() => sync()).toThrow('backend unavailable')
	expect(logger.error).not.toHaveBeenCalled()
})
