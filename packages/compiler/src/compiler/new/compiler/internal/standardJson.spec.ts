import type { Logger } from '@tevm/logger'
import type { Solc, SolcInputDescription, SolcRemapping } from '@tevm/solc'
import { describe, expect, it, vi } from 'vitest'
import { compileContracts } from './compileContracts.js'
import type { ValidatedCompileBaseOptions } from './ValidatedCompileBaseOptions.js'

const base: ValidatedCompileBaseOptions = {
	language: 'Solidity',
	hardfork: 'cancun',
	solcVersion: '0.8.28',
	compilationOutput: ['ast', 'abi'],
	throwOnVersionMismatch: true,
	throwOnCompilationError: false,
}
const source = { 'Entry.sol': 'contract Entry {}' }
const ast = { nodeType: 'SourceUnit', id: 11, nodes: [] }
const artifact = { abi: [{ type: 'fallback', stateMutability: 'payable' }] }
const reply = { sources: { 'Entry.sol': { id: 0, ast } }, contracts: { 'Entry.sol': { Entry: artifact } } }
const log = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
function compile(
	output: unknown = reply,
	options: Partial<ValidatedCompileBaseOptions> = {},
	sources: Record<string, string> = source,
	logger = log(),
) {
	const requests: SolcInputDescription[] = []
	const compiler = {
		compile(json: string) {
			requests.push(JSON.parse(json))
			return output
		},
	} as unknown as Solc
	const result = compileContracts(compiler, sources, { ...base, ...options }, logger as unknown as Logger)
	const request = requests[0]
	if (!request || requests.length !== 1) throw new Error('expected exactly one standard JSON request')
	return { request, logger, result, files: result.compilationResult, entry: result.compilationResult['Entry.sol'] }
}

describe('standard JSON settings', () => {
	it('excludes wrapper policy and cache options from solc settings', () => {
		const { request } = compile(reply, {
			cacheEnabled: true,
			cacheDirectory: 'cache',
			loggingLevel: 'debug',
			throwOnCompilationError: true,
		})
		expect(request.settings).toStrictEqual({
			evmVersion: 'cancun',
			outputSelection: { '*': { '': ['ast'], '*': ['ast', 'abi'] } },
		})
	})
	it('retains file ASTs for internal consumers of ABI-only compilation', () => {
		expect(compile(reply, { compilationOutput: ['abi'] }).request.settings?.outputSelection).toEqual({
			'*': { '': ['ast'], '*': ['abi'] },
		})
	})
	it('does not widen an empty selection to defaults', () => {
		expect(compile(reply, { compilationOutput: [] }).request.settings?.outputSelection?.['*']?.['*']).toEqual([])
	})
	it('retains explicit false for disabled IR and zero optimizer runs', () => {
		const optimizer = { enabled: true, runs: 0, details: { yul: false } }
		expect(compile(reply, { optimizer, viaIR: false }).request.settings).toMatchObject({ optimizer, viaIR: false })
	})
	it('preserves ordered contextual remappings and same-name library addresses', () => {
		const remappings: SolcRemapping = ['app/:lib/=first/', 'lib/=second/']
		const libraries = { 'a.sol': { Math: '0x01' }, 'b.sol': { Math: '0x02' } }
		expect(compile(reply, { remappings, libraries }).request.settings).toMatchObject({ remappings, libraries })
	})
	it('explicit empty replacements reach the linker', () => {
		expect(compile(reply, { libraries: {}, remappings: [] }).request.settings).toMatchObject({
			libraries: {},
			remappings: [],
		})
	})
	it('keeps debug, metadata and model checker scopes separate', () => {
		const { request } = compile(reply, {
			debug: { revertStrings: 'debug' },
			metadata: { useLiteralContent: false },
			modelChecker: { engine: 'all' },
		})
		expect(request.settings).toMatchObject({
			debug: { revertStrings: 'debug' },
			metadata: { useLiteralContent: false },
			modelChecker: { engine: 'all' },
		})
	})
	it('wraps raw ASTs as experimental input without a content field', () => {
		const { request } = compile(reply, { language: 'SolidityAST' }, { 'Entry.sol': ast } as unknown as Record<
			string,
			string
		>)
		expect(request.language).toBe('SolidityAST')
		expect(request.sources).toStrictEqual({ 'Entry.sol': { ast } })
		expect(request.settings).toMatchObject({ experimental: true })
	})
	it('Yul uses textual content without the AST switch', () => {
		const { request } = compile({}, { language: 'Yul' }, { 'Counter.yul': '{ let x := 1 }' })
		expect(request.sources).toStrictEqual({ 'Counter.yul': { content: '{ let x := 1 }' } })
		expect(request.settings).not.toHaveProperty('experimental')
	})
	it('retains empty and Unicode sources under original virtual paths', () => {
		const { request } = compile({}, {}, { 'empty.sol': '', 'src/서울.sol': '// π\r\n' })
		expect(request.sources).toStrictEqual({ 'empty.sol': { content: '' }, 'src/서울.sol': { content: '// π\r\n' } })
	})
})

describe('output projection', () => {
	it('uses source id zero independently from AST node id', () => {
		expect(compile().entry).toMatchObject({ id: 0, ast: { id: 11 } })
	})
	it('omits id and tree if the backend overdelivers source data', () => {
		const { entry } = compile(reply, { compilationOutput: ['abi'] })
		expect(Object.keys(entry ?? {})).toEqual(['contract'])
		expect(entry?.contract).toEqual({ Entry: artifact })
	})
	it('AST-only requests ignore extra contract data', () => {
		expect(compile(reply, { compilationOutput: ['ast'] }).entry).toEqual({ id: 0, ast, contract: {} })
	})
	it('empty selections create per-file shells', () => {
		expect(compile(reply, { compilationOutput: [] }).entry).toEqual({ contract: {} })
	})
	it('declaration files retain trees without a contract map', () => {
		expect(compile({ sources: reply.sources }).entry).toEqual({ id: 0, ast, contract: {} })
	})
	it('contracts remain available without a sources map', () => {
		expect(compile({ contracts: reply.contracts }).entry).toEqual({ contract: { Entry: artifact } })
	})
	it('unrequested units are excluded even when the backend compiled them', () => {
		expect(Object.keys(compile(reply, {}, { 'Requested.sol': '' }).files)).toEqual(['Requested.sol'])
	})
	it('associates output by path when provider order is reversed', () => {
		const other = { id: 23, ast: { ...ast, id: 27 } }
		const { files } = compile({ sources: { 'Z.sol': other, ...reply.sources } }, {}, { ...source, 'Z.sol': '' })
		expect(files['Entry.sol']).toMatchObject(reply.sources['Entry.sol'])
		expect(files['Z.sol']).toMatchObject(other)
	})
	it('same-name contracts in two files remain distinct', () => {
		const contracts = { ...reply.contracts, 'other.sol': { Entry: { abi: [] } } }
		const { files } = compile({ contracts }, {}, { ...source, 'other.sol': '' })
		expect(files['Entry.sol']?.contract).toEqual({ Entry: artifact })
		expect(files['other.sol']?.contract).toEqual({ Entry: { abi: [] } })
	})
	it('missing file outputs receive independent mutable contract maps', () => {
		const { files } = compile({}, {}, { ...source, 'B.sol': '' })
		expect(files['Entry.sol']?.contract).not.toBe(files['B.sol']?.contract)
	})
	it('keeps nested link references and source offsets intact', () => {
		const bytecode = {
			object: '00',
			linkReferences: { 'lib.sol': { Lib: [{ start: 4, length: 20 }] } },
			sourceMap: '1:9:0',
		}
		const output = { contracts: { 'Entry.sol': { Entry: { evm: { bytecode } } } } }
		expect(compile(output, { compilationOutput: ['evm.bytecode'] }).entry?.contract).toEqual(
			output.contracts['Entry.sol'],
		)
	})
	it('decoded objects and serialized solc-js outputs produce equivalent results', () => {
		expect(compile(JSON.stringify(reply)).result).toStrictEqual(compile(reply).result)
	})
	it('partial responses do not pick up a previous invocation’s artifacts', () => {
		const first = compile().entry
		expect(compile({}).entry).toEqual({ contract: {} })
		expect(first?.contract).toEqual({ Entry: artifact })
	})
})

const note = { severity: 'info', message: 'using experimental mode' }
const warning = {
	severity: 'warning',
	message: 'ignored hint',
	sourceLocation: { file: 'Entry.sol', start: 5, end: 7 },
}
const fatal = {
	severity: 'error',
	message: 'bad type',
	errorCode: '123',
	secondarySourceLocations: [{ file: 'B.sol', start: 1, end: 2 }],
}
describe('diagnostic stream', () => {
	it('distinguishes omitted and explicitly empty diagnostics', () => {
		expect(compile().result).not.toHaveProperty('errors')
		expect(compile({ errors: [] }).result.errors).toEqual([])
	})
	it('preserves global diagnostic indices across logger levels', () => {
		const { logger } = compile({ errors: [note, warning, fatal] })
		expect(logger.debug).toHaveBeenCalledWith('[0] Compilation info: using experimental mode')
		expect(logger.warn).toHaveBeenCalledWith('[1] Compilation warning: ignored hint')
		expect(logger.error).toHaveBeenCalledWith('[2] Compilation error: bad type')
	})
	it('warnings and notes stay nonfatal in strict mode', () => {
		const { entry, result } = compile({ ...reply, errors: [warning, note] }, { throwOnCompilationError: true })
		expect(entry?.contract).toEqual({ Entry: artifact })
		expect(result.errors).toEqual([warning, note])
	})
	it('nonthrowing callers receive partial outputs with diagnostic locations', () => {
		const { entry, result } = compile({ ...reply, errors: [fatal, warning] })
		expect(result.errors).toEqual([fatal, warning])
		expect(entry).toMatchObject({ id: 0, contract: { Entry: artifact } })
	})
	it('strict failures include all diagnostics in typed error metadata', () => {
		const errors = [note, fatal, warning]
		expect(() => compile({ errors }, { throwOnCompilationError: true })).toThrow(
			expect.objectContaining({
				name: 'CompilerOutputError',
				meta: { code: 'compilation_errors', errors },
			}),
		)
	})
	it('strict compilation reports diagnostics following the fatal error', () => {
		const logger = log()
		expect(() => compile({ errors: [fatal, warning] }, { throwOnCompilationError: true }, source, logger)).toThrow()
		expect(logger.warn).toHaveBeenCalledWith('[1] Compilation warning: ignored hint')
	})
	it('repeated messages at different source offsets retain their positions', () => {
		const other = { ...warning, sourceLocation: { ...warning.sourceLocation, start: 90, end: 92 } }
		const { result, logger } = compile({ errors: [warning, other] })
		expect(result.errors).toEqual([warning, other])
		expect(logger.warn).toHaveBeenCalledTimes(2)
	})
	it('invalid standard JSON raises a decoding error instead of a source diagnostic', () => {
		expect(() => compile('{')).toThrow(SyntaxError)
	})
})
