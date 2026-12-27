import type { Solc, SolcInputDescription } from '@tevm/solc'
import { describe, expect, it } from 'vitest'
import { compileEntry, createSolcInput } from './createSolcInput.js'

const sources = {
	'main.sol': { content: 'import "./lib.sol"; contract Main is Base {}' },
	'lib.sol': { content: 'contract Base {}' },
}
const selection = (ast: boolean, code: boolean, maps?: boolean) =>
	createSolcInput(sources, ast, code, maps).settings?.outputSelection?.['*']
const objects = ['evm.bytecode.object', 'evm.deployedBytecode.object']
const maps = ['evm.deployedBytecode.sourceMap', 'evm.bytecode.sourceMap']

describe('entry output selection', () => {
	it('ABI-only bundles avoid all code generation and file-level outputs', () => {
		expect(selection(false, false)).toStrictEqual({ '*': ['abi', 'userdoc'] })
	})
	it('a bytecode-only request includes both init and runtime objects without metadata', () => {
		expect(selection(false, true)).toStrictEqual({ '*': ['abi', 'userdoc', ...objects] })
	})
	it('ASTs use file scope while maps and metadata use contract scope', () => {
		expect(selection(true, false)).toStrictEqual({ '': ['ast'], '*': ['abi', 'userdoc', ...maps, 'metadata'] })
	})
	it('disabling maps does not disable requested bytecode or AST metadata', () => {
		expect(selection(true, true, false)).toStrictEqual({ '': ['ast'], '*': ['abi', 'userdoc', ...objects, 'metadata'] })
	})
	it('source maps can be requested independently from ASTs and bytecode', () => {
		expect(selection(false, false, true)).toStrictEqual({ '*': ['abi', 'userdoc', ...maps] })
	})
	it('mutating wildcard outputs cannot change a subsequent build', () => {
		const first = selection(true, true)
		first?.['*']?.pop()
		first?.['']?.pop()
		expect(selection(true, true)).toStrictEqual({
			'': ['ast'],
			'*': ['abi', 'userdoc', ...objects, ...maps, 'metadata'],
		})
	})
})

const stackError = { severity: 'error', type: 'CompilerError', message: 'Compiler error: Stack too deep. Try viaIR.' }
const failure = { errors: [stackError] }
const success = { contracts: { 'main.sol': { Main: { abi: [] } } } }
function run(replies: unknown[], ast = true, code = false) {
	const inputs: SolcInputDescription[] = []
	const compiler = {
		compile(input: string) {
			inputs.push(JSON.parse(input))
			if (inputs.length > replies.length) throw new Error('unexpected compiler retry')
			const reply = replies[inputs.length - 1]
			if (reply instanceof Error) throw reply
			return reply
		},
	} as unknown as Solc
	return { ...compileEntry(compiler, sources, ast, code), inputs }
}

describe('optional source-map retry policy', () => {
	it('sends the reported standard JSON input on the first attempt', () => {
		const { inputs, input } = run([success])
		expect(inputs).toStrictEqual([input])
		expect(input).toMatchObject({ language: 'Solidity', sources })
	})
	it('does not retry a warning containing the stack diagnostic', () => {
		const output = { errors: [{ ...stackError, severity: 'warning' }] }
		expect(run([output]).output).toEqual(output)
	})
	it('does not treat a parser diagnostic quoting the compiler message as a stack limit', () => {
		const output = { errors: [{ ...stackError, type: 'ParserError' }] }
		expect(run([output]).output).toEqual(output)
	})
	it('preserves other code-generation errors even if their source excerpt mentions the stack limit', () => {
		const output = { errors: [{ ...stackError, message: 'Invalid code', formattedMessage: 'Stack too deep' }] }
		expect(run([output]).output).toEqual(output)
	})
	it('never retries when neither bytecode nor maps was requested', () => {
		expect(run([failure], false, false).output).toEqual(failure)
	})
	it('does not silently drop maps for mandatory bytecode builds', () => {
		expect(run([failure], true, true).output).toEqual(failure)
	})
	it('finds the stack error even after unrelated diagnostics', () => {
		const warning = { severity: 'warning', type: 'Warning', message: 'unused' }
		expect(run([{ errors: [warning, stackError] }, success]).output).toEqual(success)
	})
	it('multiple stack errors still trigger just one retry', () => {
		expect(run([{ errors: [stackError, stackError] }, success]).inputs).toHaveLength(2)
	})
	it('the retry retains every dependency and drops only the map fields', () => {
		const { inputs, input } = run([failure, success])
		expect(inputs).toStrictEqual([createSolcInput(sources, true, false), createSolcInput(sources, true, false, false)])
		expect(input).toStrictEqual(inputs[1])
	})
	it('partial artifacts from a failed attempt never leak into successful output', () => {
		const partial = { ...failure, contracts: { 'lib.sol': { Base: { abi: [] } } } }
		expect(run([partial, success]).output).toStrictEqual(success)
	})
	it('fallback diagnostics replace rather than accumulate first-pass errors', () => {
		const result = { ...success, errors: [{ severity: 'warning', message: 'unused', type: 'Warning' }] }
		expect(run([failure, result]).output).toStrictEqual(result)
	})
	it('a second stack error is returned without recursion', () => {
		const result = run([failure, failure])
		expect(result.output).toStrictEqual(failure)
		expect(result.inputs).toHaveLength(2)
	})
	it('a thrown compilation exception is never diagnosed by matching its text', () => {
		expect(() => run([new Error('Stack too deep')])).toThrow('Stack too deep')
	})
	it('a failed second invocation is surfaced to the caller', () => {
		expect(() => run([failure, new Error('compiler unavailable')])).toThrow('compiler unavailable')
	})
	it('the retry decision and output support standard JSON strings on both calls', () => {
		expect(run([JSON.stringify(failure), JSON.stringify(success)]).output).toEqual(success)
	})
})
