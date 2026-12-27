import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { generateTevmBody } from './generateTevmBody.js'

type Input = { abi?: unknown[]; contractName?: string; evm?: unknown; userdoc?: unknown }
type Config = {
	name: string
	abi?: unknown[]
	humanReadableAbi?: string[]
	bytecode?: string
	deployedBytecode?: string
}
function configurations(inputs: Record<string, Input>, code = true) {
	const artifacts = Object.fromEntries(Object.entries(inputs).map(([name, fields]) => [name, { abi: [], ...fields }]))
	const output = runSync(generateTevmBody(artifacts as unknown as Artifacts, 'ts', code))
	const source = ts.createSourceFile('entry.ts', output, ts.ScriptTarget.Latest, true)
	const configs: Config[] = []
	for (const statement of source.statements) {
		if (!ts.isVariableStatement(statement)) continue
		for (const { initializer } of statement.declarationList.declarations) {
			if (initializer && ts.isAsExpression(initializer))
				configs.push(JSON.parse(initializer.expression.getText(source)))
		}
	}
	return configs
}
function config(input: Input, code = true) {
	const [result] = configurations({ Book: input }, code)
	if (!result) throw new Error('missing contract options')
	return result
}
const evm = { bytecode: { object: '000AbC' }, deployedBytecode: { object: 'FF00' } }
const read = {
	type: 'function',
	name: 'read',
	stateMutability: 'view',
	inputs: [],
	outputs: [{ type: 'uint256', name: 'value' }],
}
const event = {
	type: 'event',
	name: 'Change',
	anonymous: false,
	inputs: [
		{ name: 'sender', type: 'address', indexed: true },
		{ name: 'value', type: 'uint256', indexed: false },
	],
}
const anonymous = { ...event, anonymous: true }
const signatures = (...abi: unknown[]) => config({ abi }).humanReadableAbi

it('uses the exported artifact key rather than the raw contractName field', () => {
	expect(config({ contractName: 'Wrong' }).name).toBe('Book')
})
it('a contract without members starts with an explicit empty signature list', () => {
	expect(config({})).toStrictEqual({ name: 'Book', humanReadableAbi: [] })
})
it('method docs stay outside the createContract configuration', () => {
	expect(config({ userdoc: { notice: 'Text', methods: { 'read()': { notice: 'Current' } } } })).not.toHaveProperty(
		'userdoc',
	)
})
it('bytecode prefixing preserves leading zeroes and hex case', () => {
	expect(config({ evm })).toMatchObject({ bytecode: '0x000AbC', deployedBytecode: '0xFF00' })
})
it('empty creation code leaves valid deployed code available', () => {
	const params = config({ evm: { ...evm, bytecode: { object: '' } } })
	expect(params).not.toHaveProperty('bytecode')
	expect(params.deployedBytecode).toBe('0xFF00')
})
it('creation-only artifacts omit the runtime field entirely', () => {
	const params = config({ evm: { bytecode: evm.bytecode } })
	expect(params.bytecode).toBe('0x000AbC')
	expect(params).not.toHaveProperty('deployedBytecode')
})
it('map-only builds do not produce placeholder bytecode', () => {
	expect(config({ evm: { bytecode: { sourceMap: '1:2:0' }, deployedBytecode: { sourceMap: '3:4:0' } } })).toEqual(
		config({}),
	)
})
it('turning off code generation removes both bytecode fields from script options', () => {
	expect(config({ evm, abi: [read] }, false)).toStrictEqual(config({ abi: [read] }))
})
it('link references do not become contract configuration fields', () => {
	const bytecode = { ...evm.bytecode, linkReferences: { 'Lib.sol': { Lib: [{ start: 1, length: 20 }] } } }
	expect(config({ evm: { ...evm, bytecode } })).toEqual(config({ evm }))
})
it('mixed interfaces and deployable entries retain independent options in input order', () => {
	expect(
		configurations({ Z: { evm }, A: {}, M: { evm: { bytecode: { object: '00' } } } }).map((c) => [
			c.name,
			c.bytecode,
			c.deployedBytecode,
		]),
	).toEqual([
		['Z', '0x000AbC', '0xFF00'],
		['A', undefined, undefined],
		['M', '0x00', undefined],
	])
})
it('contract aliases never appear in the name passed to createContract', () => {
	expect(configurations({ default: {}, createContract: {}, Contract: {} }).map((c) => c.name)).toEqual([
		'default',
		'createContract',
		'Contract',
	])
})
it('suppression of the raw artifact export does not suppress the artifacts contract', () => {
	expect(configurations({ artifacts: { evm } })).toEqual([
		{ name: 'artifacts', humanReadableAbi: [], bytecode: '0x000AbC', deployedBytecode: '0xFF00' },
	])
})
it('a named return value remains in the human-readable signature', () => {
	expect(signatures(read)).toEqual(['function read() view returns (uint256 value)'])
})
it('an unnamed return value has no generated placeholder name', () => {
	expect(signatures({ ...read, outputs: [{ name: '', type: 'uint256' }] })).toEqual([
		'function read() view returns (uint256)',
	])
})
it('mutability and empty results render a minimal nonpayable function', () => {
	expect(signatures({ ...read, name: 'refresh', stateMutability: 'nonpayable', outputs: [] })).toEqual([
		'function refresh()',
	])
})
it('payability remains explicit for a no-output call', () => {
	expect(signatures({ ...read, name: 'deposit', stateMutability: 'payable', outputs: [] })).toEqual([
		'function deposit() payable',
	])
})
it('human-readable custom errors preserve argument order and names', () => {
	expect(
		signatures({
			type: 'error',
			name: 'Short',
			inputs: [
				{ type: 'uint256', name: 'available' },
				{ type: 'uint256', name: 'needed' },
			],
		}),
	).toEqual(['error Short(uint256 available, uint256 needed)'])
})
it('constructor signatures retain arguments and payable state', () => {
	expect(
		signatures({ type: 'constructor', stateMutability: 'payable', inputs: [{ name: 'owner', type: 'address' }] }),
	).toEqual(['constructor(address owner) payable'])
})
it('a normal event marks only its indexed input', () => {
	expect(signatures(event)).toEqual(['event Change(address indexed sender, uint256 value)'])
})
it('missing anonymous flag selects the same representation as explicit false', () => {
	expect(signatures({ type: event.type, name: event.name, inputs: event.inputs })).toEqual(signatures(event))
})
it('a trailing anonymous event switches the complete ABI to structured data', () => {
	const abi = [read, event, anonymous]
	const result = config({ abi })
	expect(result.abi).toEqual(abi)
	expect(result).not.toHaveProperty('humanReadableAbi')
})
it('a structured ABI preserves solc internal type metadata', () => {
	const abi = [anonymous, { ...read, outputs: [{ type: 'address', internalType: 'contract Book', name: 'book' }] }]
	expect(config({ abi }).abi).toEqual(abi)
})
it('the anonymous-event fallback is scoped to its own contract', () => {
	const [first, second] = configurations({ A: { abi: [anonymous] }, B: { abi: [event] } })
	expect(first?.abi).toEqual([anonymous])
	expect(second?.humanReadableAbi).toEqual(signatures(event))
})
it('structured ABI mode and bytecode inclusion are independent', () => {
	const result = config({ abi: [anonymous], evm }, false)
	expect(result).toStrictEqual({ name: 'Book', abi: [anonymous] })
})
it('repeated ABI entries remain ordered rather than being merged by name', () => {
	expect(signatures(read, event, read)).toEqual([
		'function read() view returns (uint256 value)',
		'event Change(address indexed sender, uint256 value)',
		'function read() view returns (uint256 value)',
	])
})
it('tuple array parameters keep component names and array dimensions', () => {
	const input = {
		name: 'rows',
		type: 'tuple[][2]',
		components: [
			{ name: 'count', type: 'uint32' },
			{ name: 'active', type: 'bool' },
		],
	}
	expect(signatures({ ...read, inputs: [input] })).toEqual([
		'function read((uint32 count, bool active)[][2] rows) view returns (uint256 value)',
	])
})
it('fixed-size array results keep dimensions and order in multi-value returns', () => {
	expect(
		signatures({
			...read,
			outputs: [
				{ name: 'values', type: 'bytes32[3]' },
				{ name: 'ok', type: 'bool' },
			],
		}),
	).toEqual(['function read() view returns (bytes32[3] values, bool ok)'])
})
it('ABI parameter names act independently from documentation method keys', () => {
	const params = config({ abi: [read], userdoc: { methods: { 'read(uint256)': { notice: 'Other overload' } } } })
	expect(params.humanReadableAbi).toEqual(signatures(read))
})
it('the original ABI and bytecode objects can be shared between contract entries', () => {
	const shared = { abi: [read], evm }
	const before = JSON.stringify(shared)
	const configs = configurations({ Vault: shared, Other: shared })
	expect(configs[1]).toEqual({ ...configs[0], name: 'Other' })
	expect(JSON.stringify(shared)).toEqual(before)
})
it('runtime and declaration helper collisions retain different ABI and code values', () => {
	const options = configurations({
		Book: { abi: [read] },
		_Book: { evm },
		_abiBook: { abi: [anonymous] },
		_nameBook: { abi: [event] },
	})
	expect(options.map((c) => [c.name, c.humanReadableAbi?.length, c.abi?.length, c.bytecode])).toEqual([
		['Book', 1, undefined, undefined],
		['_Book', 0, undefined, '0x000AbC'],
		['_abiBook', undefined, 1, undefined],
		['_nameBook', 1, undefined, undefined],
	])
})
