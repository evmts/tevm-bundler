import { expect, it } from 'vitest'
import { artifact, compile, file, source } from './testing-utils.local.js'

const body = 'contract Entry { uint public value; }'
const options = { '*': { '*': ['metadata'] } } satisfies import('./index.js').SolcOutputSelection
it('an empty output selection performs analysis without emitting artifacts', () => {
	const result = compile(body, {})
	expect(result.contracts).toBeUndefined()
	expect(result.errors?.filter((e) => e.severity === 'error') ?? []).toEqual([])
})
it('an ABI-only request omits code and documentation fields', () => {
	expect(Object.keys(artifact(compile(body)))).toEqual(['abi'])
})
it('a named contract selection filters sibling contracts from the same source', () => {
	const output = compile(`${body} contract Other {}`, { [file]: { Other: ['abi'] } })
	expect(output.contracts).toEqual({ [file]: { Other: { abi: [] } } })
})
it('wildcard and named output selections combine without leaking sibling metadata', () => {
	const output = compile(`${body} contract Other {}`, { '*': { '*': ['abi'] }, [file]: { Entry: ['metadata'] } })
	expect(Object.keys(artifact(output)).sort()).toEqual(['abi', 'metadata'])
	expect(Object.keys(artifact(output, 'Other'))).toEqual(['abi'])
})
it('file-only AST selection works independently of contract output', () => {
	const result = compile(body, { '*': { '': ['ast'] } })
	expect(result.sources[file]?.ast).toMatchObject({ nodeType: 'SourceUnit', absolutePath: file })
	expect(result.contracts).toBeUndefined()
})
it('parse-only AST generation keeps syntactically valid unresolved names', () => {
	const output = compile('contract Entry { Unknown public row; }', { '*': { '': ['ast'] } }, { stopAfter: 'parsing' })
	expect(output.sources[file]?.ast.nodes).toContainEqual(
		expect.objectContaining({ nodeType: 'ContractDefinition', name: 'Entry' }),
	)
	expect(output.errors?.filter((e) => e.severity === 'error') ?? []).toEqual([])
})
it('AST source offsets select the original contract text after the header', () => {
	const ast = compile(body, { '*': { '': ['ast'] } }).sources[file]!.ast
	const declaration = ast.nodes.find((n) => n.nodeType === 'ContractDefinition')!
	const [start, length] = declaration.src.split(':').map(Number)
	expect(source(body).slice(start!, start! + length!)).toBe(body)
})
it('contract metadata identifies the exact selected source and declaration', () => {
	const output = compile(`contract One {} ${body}`, options)
	expect(JSON.parse(artifact(output).metadata).settings.compilationTarget).toEqual({ [file]: 'Entry' })
	expect(JSON.parse(artifact(output, 'One').metadata).settings.compilationTarget).toEqual({ [file]: 'One' })
})
it('literal source metadata embeds the complete supplied file', () => {
	const contract = artifact(compile(body, options, { metadata: { useLiteralContent: true } }))
	const record = JSON.parse(contract.metadata).sources[file]
	expect(record.content).toBe(source(body))
	expect(record).not.toHaveProperty('urls')
})
it('the requested EVM target and optimizer runs reach metadata', () => {
	const result = artifact(compile(body, options, { evmVersion: 'paris', optimizer: { enabled: true, runs: 777 } }))
	expect(JSON.parse(result.metadata).settings).toMatchObject({
		evmVersion: 'paris',
		optimizer: { enabled: true, runs: 777 },
	})
})
it('metadata contains a public ABI even when no separate ABI artifact was requested', () => {
	const contract = artifact(compile(body, options))
	expect(contract).not.toHaveProperty('abi')
	expect(JSON.parse(contract.metadata).output.abi).toMatchObject([{ name: 'value' }])
})
it('user documentation distinguishes contract and method notices', () => {
	const documented =
		'/// @notice The entry\ncontract Entry {\n/// @notice Read the entry\nfunction read() external pure returns (uint) {return 3;} }'
	expect(artifact(compile(documented, { '*': { '*': ['userdoc'] } })).userdoc).toMatchObject({
		notice: 'The entry',
		methods: { 'read()': { notice: 'Read the entry' } },
	})
})
it('developer documentation retains parameters keyed by canonical function signature', () => {
	const documented =
		'contract Entry {\n/// @dev Writes a value\n/// @param n Number to write\nfunction write(uint n) external {} }'
	expect(artifact(compile(documented, { '*': { '*': ['devdoc'] } })).devdoc).toMatchObject({
		methods: { 'write(uint256)': { details: 'Writes a value', params: { n: 'Number to write' } } },
	})
})
it('an empty storage layout has a null type table', () => {
	expect(artifact(compile('contract Entry {}', { '*': { '*': ['storageLayout'] } })).storageLayout).toEqual({
		storage: [],
		types: null,
	})
})
it('packed storage preserves byte offsets and spills onto the next slot', () => {
	const contract = artifact(
		compile('contract Entry { uint128 a; uint128 b; bool c; }', { '*': { '*': ['storageLayout'] } }),
	)
	expect(contract.storageLayout.storage).toMatchObject([
		{ label: 'a', slot: '0', offset: 0 },
		{ label: 'b', slot: '0', offset: 16 },
		{ label: 'c', slot: '1', offset: 0 },
	])
})
it('constant and immutable state consume no persistent storage slots', () => {
	const contract = artifact(
		compile('contract Entry { uint constant A=3; uint immutable b=5; uint c; }', { '*': { '*': ['storageLayout'] } }),
	)
	expect(contract.storageLayout.storage).toMatchObject([{ label: 'c', slot: '0' }])
})
it('a dynamic array exposes its base type through the storage type table', () => {
	const { storage, types } = artifact(
		compile('contract Entry { uint64[] rows; }', { '*': { '*': ['storageLayout'] } }),
	).storageLayout
	expect(types?.[storage[0]!.type]).toMatchObject({ encoding: 'dynamic_array', base: 't_uint64', label: 'uint64[]' })
})
it('a mapping exposes key and value descriptors alongside the entry slot', () => {
	const { storage, types } = artifact(
		compile('contract Entry { mapping(address=>bool) flags; }', { '*': { '*': ['storageLayout'] } }),
	).storageLayout
	expect(types?.[storage[0]!.type]).toMatchObject({ encoding: 'mapping', key: 't_address', value: 't_bool' })
})
it('creation bytecode can be selected without deployed code or opcodes', () => {
	const evm = artifact(compile(body, { '*': { '*': ['evm.bytecode.object'] } })).evm
	expect(Object.keys(evm)).toEqual(['bytecode'])
	expect(Object.keys(evm.bytecode)).toEqual(['object'])
	expect(evm.bytecode.object).toMatch(/^(?:[a-f0-9]{2})+$/)
})
it('deployed opcodes can be requested without emitting a bytecode object', () => {
	const output = artifact(compile(body, { '*': { '*': ['evm.deployedBytecode.opcodes'] } })).evm
	expect(output.deployedBytecode.opcodes).toContain('PUSH')
	expect(output.deployedBytecode).not.toHaveProperty('object')
})
it('interfaces have explicit empty creation and deployed objects', () => {
	const output = compile('interface Entry {function read() external;}', {
		'*': { '*': ['evm.bytecode.object', 'evm.deployedBytecode.object'] },
	})
	expect(artifact(output).evm).toEqual({ bytecode: { object: '' }, deployedBytecode: { object: '' } })
})
it('source mapping output includes the source unit id', () => {
	const output = compile(body, { '*': { '*': ['evm.bytecode.sourceMap'] } })
	const first = artifact(output).evm.bytecode.sourceMap.split(';')[0]!
	expect(Number(first.split(':')[2])).toBe(output.sources[file]?.id)
})
it('IR generation names the emitted deployment object', () => {
	expect(artifact(compile(body, { '*': { '*': ['ir'] } })).ir).toMatch(/object "Entry_\d+"/)
})
it('deployed code marks immutable patch locations for a public immutable getter', () => {
	const output = compile('contract Entry {uint public immutable id=5;}', {
		'*': { '*': ['evm.deployedBytecode.immutableReferences'] },
	})
	expect(artifact(output).evm.deployedBytecode).toMatchObject({ immutableReferences: expect.any(Object) })
	const refs = Reflect.get(artifact(output).evm.deployedBytecode, 'immutableReferences') as Record<
		string,
		{ start: number; length: number }[]
	>
	expect(Object.values(refs).flat()).toContainEqual({ start: expect.any(Number), length: 32 })
})
it('gas estimates identify the external getter by signature', () => {
	const output = compile(body, { '*': { '*': ['evm.gasEstimates'] } })
	expect(artifact(output).evm.gasEstimates.external).toHaveProperty('value()')
})
