import { expect, it } from 'vitest'
import { artifact, compile } from './testing-utils.local.js'

const abi = (members: string) => artifact(compile(`contract Entry { ${members} }`)).abi
it('contracts with no public interface return an empty ABI', () => {
	expect(abi('uint private hidden; function helper() internal {}')).toEqual([])
})
it('a payable constructor retains its ordered deployment inputs', () => {
	expect(abi('constructor(address owner,uint amount) payable {}')).toMatchObject([
		{
			type: 'constructor',
			stateMutability: 'payable',
			inputs: [
				{ name: 'owner', type: 'address' },
				{ name: 'amount', type: 'uint256' },
			],
		},
	])
})
it('an implicit constructor is not synthesized alongside a getter', () => {
	expect(abi('uint public total;').map((item) => item.type)).toEqual(['function'])
})
it('receive and fallback remain separate ABI entry kinds', () => {
	expect(abi('receive() external payable {} fallback() external {}')).toEqual(
		expect.arrayContaining([
			{ type: 'receive', stateMutability: 'payable' },
			{ type: 'fallback', stateMutability: 'nonpayable' },
		]),
	)
})
it('indexed event arguments retain their positions', () => {
	expect(abi('event Changed(uint beforeValue, uint indexed afterValue);')).toMatchObject([
		{
			type: 'event',
			anonymous: false,
			inputs: [
				{ indexed: false, name: 'beforeValue' },
				{ indexed: true, name: 'afterValue' },
			],
		},
	])
})
it('an anonymous event carries its ABI marker', () => {
	expect(abi('event Recorded(address indexed actor) anonymous;')).toMatchObject([
		{ type: 'event', name: 'Recorded', anonymous: true },
	])
})
it('custom errors retain their argument names and types', () => {
	expect(abi('error Missing(bytes32 key, uint64 at);')).toMatchObject([
		{
			type: 'error',
			name: 'Missing',
			inputs: [
				{ name: 'key', type: 'bytes32' },
				{ name: 'at', type: 'uint64' },
			],
		},
	])
})
it('an overloaded name has a separate ABI entry per signature', () => {
	const entries = abi('function store(uint8 v) external {} function store(bytes32 v) external {}')
	expect(entries).toHaveLength(2)
	expect(entries).toEqual(
		expect.arrayContaining(
			['bytes32', 'uint8'].map((type) =>
				expect.objectContaining({ name: 'store', inputs: [expect.objectContaining({ type })] }),
			),
		),
	)
})
it('unnamed function parameters and return values stay unnamed', () => {
	expect(abi('function id(uint) external pure returns (uint) {return 7;}')).toMatchObject([
		{ inputs: [{ name: '' }], outputs: [{ name: '' }] },
	])
})
it('public array getters consume one index per dimension', () => {
	expect(abi('bool[2][] public flags;')).toMatchObject([
		{ inputs: [{ type: 'uint256' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
	])
})
it('nested mappings expose keys from outermost to innermost', () => {
	expect(abi('mapping(address => mapping(bytes32 => uint128)) public values;')).toMatchObject([
		{ inputs: [{ type: 'address' }, { type: 'bytes32' }], outputs: [{ type: 'uint128' }] },
	])
})
it('struct getters omit container members that cannot be returned automatically', () => {
	expect(abi('struct Row { uint id; uint[] notes; bool active; } Row public row;')).toMatchObject([
		{
			outputs: [
				{ name: 'id', type: 'uint256' },
				{ name: 'active', type: 'bool' },
			],
		},
	])
})
it('struct array inputs are encoded as tuples with named components', () => {
	expect(abi('struct Row { uint8 x; address y; } function batch(Row[] calldata rows) external {}')).toMatchObject([
		{
			inputs: [
				{
					type: 'tuple[]',
					internalType: 'struct Entry.Row[]',
					components: [
						{ name: 'x', type: 'uint8' },
						{ name: 'y', type: 'address' },
					],
				},
			],
		},
	])
})
it('nested structs remain nested in returned tuple components', () => {
	expect(
		abi(
			'struct Inner { uint32 value; } struct Outer { Inner row; } function get() external pure returns (Outer memory) { return Outer(Inner(1)); }',
		),
	).toMatchObject([
		{
			outputs: [
				{
					type: 'tuple',
					components: [{ type: 'tuple', name: 'row', components: [{ name: 'value', type: 'uint32' }] }],
				},
			],
		},
	])
})
it('enum parameters retain their source type and ABI integer representation', () => {
	expect(abi('enum Mode { A,B } function select(Mode m) external {}')).toMatchObject([
		{ inputs: [{ type: 'uint8', internalType: 'enum Entry.Mode' }] },
	])
})
it('user-defined value types keep their label and underlying representation', () => {
	const output = compile('type Units is uint64; contract Entry { function set(Units n) external {} }')
	expect(artifact(output).abi).toMatchObject([{ inputs: [{ type: 'uint64', internalType: 'Units' }] }])
})
it('contract-typed parameters use addresses without losing source names', () => {
	expect(
		artifact(compile('contract Peer {} contract Entry { function set(Peer peer) external {} }')).abi,
	).toMatchObject([{ inputs: [{ type: 'address', internalType: 'contract Peer' }] }])
})
it('payable address annotations remain visible on ordinary address inputs', () => {
	expect(abi('function assign(address payable receiver) external {}')).toMatchObject([
		{ inputs: [{ name: 'receiver', type: 'address', internalType: 'address payable' }] },
	])
})
it('fixed and dynamic parameter array extents survive canonicalization', () => {
	expect(abi('function matrix(int[][3] calldata rows) external {}')).toMatchObject([
		{ inputs: [{ type: 'int256[][3]' }] },
	])
})
it('multiple named return values retain declaration order', () => {
	expect(
		abi('function state() external pure returns (bool ready, bytes1 value) { return (true,0x01); }'),
	).toMatchObject([
		{
			outputs: [
				{ name: 'ready', type: 'bool' },
				{ name: 'value', type: 'bytes1' },
			],
		},
	])
})
it('payable functions without returns have no output arguments', () => {
	expect(abi('function deposit() external payable {}')).toEqual([
		{ type: 'function', name: 'deposit', inputs: [], outputs: [], stateMutability: 'payable' },
	])
})
it('overridden inherited methods appear once with their derived mutability', () => {
	const output = compile(
		'contract Base { function get() external view virtual returns(uint){return 1;} } contract Entry is Base { function get() external pure override returns(uint){return 2;} }',
	)
	expect(artifact(output).abi).toMatchObject([{ name: 'get', stateMutability: 'pure' }])
	expect(artifact(output, 'Base').abi).toMatchObject([{ name: 'get', stateMutability: 'view' }])
})
it('base constructors are not inherited as deployment inputs', () => {
	const output = compile('contract Base { constructor(uint n) {} } contract Entry is Base(9) {}')
	expect(artifact(output).abi).toEqual([])
	expect(artifact(output, 'Base').abi).toMatchObject([{ type: 'constructor' }])
})
it('a public constant generates a parameterless getter', () => {
	expect(abi('uint16 public constant LIMIT=128;')).toMatchObject([
		{ name: 'LIMIT', inputs: [], outputs: [{ type: 'uint16' }], stateMutability: 'view' },
	])
})
it('library internal functions stay out of the externally callable surface', () => {
	const output = compile(
		'library Entry { function local() internal {} function visible() external pure returns(uint) {return 1;} }',
	)
	expect(artifact(output).abi).toMatchObject([{ name: 'visible', stateMutability: 'pure' }])
})
