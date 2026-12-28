import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Result } from './testing-utils.hooks.js'
import { diskFile, header, type Project, project } from './testing-utils.project.js'

vi.mock('./bunFile.js', () => ({ file: (path: string) => diskFile(path) }))
const id = 'src/Canvas.s.sol'
const source = `${header}
import "./Base.sol";
interface CanvasView { function size() external view returns (uint32); }
/// @notice Displays a drawing
contract Canvas is Base {
 struct Point { uint32 x; uint32 y; }
 event Changed(uint32 indexed row, string caption);
 error MissingRow(uint32 row);
 mapping(uint32 row => string caption) public labels;
 constructor(uint32 start) { revision=start; }
 /// @notice Read a stored caption
 function caption(uint32 row) external view returns(string memory text){ return labels[row]; }
 function points(Point[] calldata input) external pure returns(Point[] memory){ return input; }
 function rename(uint32 row,string calldata name) external {
  if (row==0) revert MissingRow(row);
  labels[row]=name;
  emit Changed(row,name);
 }
}
contract Sample { function count() external pure returns(uint32) {return 0;} }
`
interface Item {
	type: string
	name?: string
}
interface Artifact {
	contractName: string
	abi: Item[]
	evm: { bytecode: { object: string }; deployedBytecode: { object: string } }
	userdoc: { notice: string; methods: Record<string, { notice: string }> }
}
interface Contract {
	name: string
	bytecode?: string
	deployedBytecode?: string
}
interface Generated extends Record<string, unknown> {
	Canvas: Contract
	Sample: Contract
	CanvasView: Contract
	artifacts: { Canvas: Artifact; Sample: Artifact; CanvasView: Artifact }
}
let p: Project
let result: Result
let generated: Generated
let stored: {
	artifacts: Generated['artifacts']
	modules: Record<string, { rawCode: string; code: string }>
	solcInput: { sources: Record<string, { content: string }> }
}
beforeAll(async () => {
	p = project()
	p.write('src/Base.sol', `${header}contract Base { uint32 public revision; }`)
	p.write(id, source)
	result = await p.compile(id)
	generated = (await p.consume(result)) as Generated
	stored = JSON.parse(readFileSync(p.cache(id, 'artifacts.json'), 'utf8'))
}, 60000)
afterAll(() => p.close())
const member = (name: string) => generated.artifacts.Canvas.abi.find((item) => item.name === name)

it('the Bun callback returns a complete generated graph including the local imported source', () => {
	expect([...result.watchFiles].sort()).toEqual([p.path('src/Base.sol'), p.path(id)])
})
it('the graph preserves the original source and sends the resolved import to the compiler', () => {
	const entry = p.path(id)
	const rewritten = source.replace('./Base.sol', p.path('src/Base.sol').replaceAll('\\', '/'))
	expect(stored.modules[entry]).toMatchObject({ rawCode: source, code: rewritten })
	expect(stored.solcInput.sources[entry]?.content).toBe(rewritten)
})
it('the runtime artifact table is identical to the persisted one', () => {
	expect(generated.artifacts).toEqual(stored.artifacts)
})
it('only entry declarations become named exported artifacts', () => {
	expect(Object.keys(generated.artifacts).sort()).toEqual(['Canvas', 'CanvasView', 'Sample'])
	expect(generated).not.toHaveProperty('Base')
})
it('both concrete contracts keep their own constructor bytes', () => {
	for (const name of ['Canvas', 'Sample'] as const) {
		expect(generated[name].name).toBe(name)
		expect(generated[name].bytecode).toBe(`0x${stored.artifacts[name].evm.bytecode.object}`)
	}
	expect(generated.Canvas.bytecode).not.toBe(generated.Sample.bytecode)
})
it('deployed runtime code comes from the separate deployed field', () => {
	expect(generated.Canvas.deployedBytecode).toBe(`0x${stored.artifacts.Canvas.evm.deployedBytecode.object}`)
	expect(generated.Canvas.deployedBytecode).not.toBe(generated.Canvas.bytecode)
})
it('a script interface retains its callable ABI without deployable code', () => {
	expect(generated.CanvasView.bytecode).toBeUndefined()
	expect(generated.CanvasView.deployedBytecode).toBeUndefined()
	expect(generated.artifacts.CanvasView.abi).toMatchObject([{ name: 'size', stateMutability: 'view' }])
})
it('an inherited getter is on the derived contract surface', () => {
	expect(member('revision')).toMatchObject({ inputs: [], outputs: [{ type: 'uint32' }], stateMutability: 'view' })
})
it('a second concrete artifact keeps an isolated method list', () => {
	expect(generated.artifacts.Sample.abi).toMatchObject([{ name: 'count', type: 'function', stateMutability: 'pure' }])
	expect(member('count')).toBeUndefined()
})
it('a typed constructor remains distinct from regular actions', () => {
	expect(generated.artifacts.Canvas.abi.filter((i) => i.type === 'constructor')).toMatchObject([
		{ inputs: [{ name: 'start', type: 'uint32' }], stateMutability: 'nonpayable' },
	])
})
it('a public mapping getter retains both the input key and the named return', () => {
	expect(member('labels')).toMatchObject({
		inputs: [{ name: 'row', type: 'uint32' }],
		outputs: [{ name: 'caption', type: 'string' }],
	})
})
it('a struct array preserves component names and order on both sides of a pure method', () => {
	const tuple = {
		type: 'tuple[]',
		components: [
			{ name: 'x', type: 'uint32' },
			{ name: 'y', type: 'uint32' },
		],
	}
	expect(member('points')).toMatchObject({ inputs: [tuple], outputs: [tuple] })
})
it('event index flags stay attached to their corresponding fields', () => {
	expect(member('Changed')).toMatchObject({
		type: 'event',
		inputs: [
			{ name: 'row', indexed: true },
			{ name: 'caption', indexed: false },
		],
	})
})
it('a typed custom error survives generated JavaScript serialization', () => {
	expect(member('MissingRow')).toMatchObject({ type: 'error', inputs: [{ name: 'row', type: 'uint32' }] })
})
it('a write method with no return keeps the parameter types and empty output list', () => {
	expect(member('rename')).toMatchObject({
		inputs: [{ type: 'uint32' }, { type: 'string' }],
		outputs: [],
		stateMutability: 'nonpayable',
	})
})
it('the contract notice is available as artifact metadata and in generated documentation', () => {
	expect(generated.artifacts.Canvas.userdoc.notice).toBe('Displays a drawing')
	expect(result.contents).toContain(' * Displays a drawing')
})
it('the method notice is associated with its canonical parameter list', () => {
	expect(generated.artifacts.Canvas.userdoc.methods['caption(uint32)']?.notice).toBe('Read a stored caption')
	expect(result.contents).toContain('@property caption(uint32) Read a stored caption')
})
