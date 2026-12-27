import { defaultConfig } from '@tevm/config'
import solc from 'solc'
import { beforeAll, expect, it, vi } from 'vitest'
import { resolveArtifacts, resolveArtifactsSync } from './index.js'
import type { ResolvedArtifacts } from './types.js'

const root = '/compiler-app'
const path = root + '/Store.s.sol'
const lib = root + '/Base.sol'
const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const base =
	header + 'abstract contract Base { uint32 public revision; function read() external view virtual returns (uint32); }'
const store =
	header +
	`
import { Base } from "./Base.sol";
interface Reader { function read() external view returns(uint32); }
contract Store is Base {
 struct Item { address owner; uint32 count; }
 error Empty(uint32 index);
 event Updated(address indexed user, uint32 value);
 constructor(uint32 initial) payable { revision = initial; }
 receive() external payable {}
 fallback() external {}
 /// @notice Returns current revision
 function read() external view override returns(uint32) { return revision; }
 function update(uint32 value) external {
   if (value == 0) revert Empty(value);
   revision=value;
   emit Updated(msg.sender,value);
 }
 function update() external { ++revision; }
 function echo(Item[] calldata items) external pure returns(Item[] memory) { return items; }
}
contract Mirror { function store() external pure returns(string memory){ return "mirror"; } }
`

function project(content = store) {
	const sources = new Map([
		[path, content],
		[lib, base],
	])
	const read = (file: string) => {
		const text = sources.get(file)
		if (text === undefined) throw new Error('missing ' + file)
		return text
	}
	const files = {
		readFileSync: read,
		readFile: async (file: string) => read(file),
		existsSync: (file: string) => sources.has(file),
		exists: async (file: string) => sources.has(file),
	}
	const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn() }
	const sync = (ast = true, code = true) =>
		resolveArtifactsSync(path, root, logger, defaultConfig, ast, code, files, solc)
	const build = (ast = true, code = true) => resolveArtifacts(path, root, logger, defaultConfig, ast, code, files, solc)
	return { sources, logger, sync, build }
}

let built: ResolvedArtifacts
beforeAll(async () => {
	built = await project().build()
})
const abi = () => built.artifacts['Store']?.abi
it('publishes all entry declarations without exporting an imported base', () => {
	expect(Object.keys(built.artifacts).sort()).toEqual(['Mirror', 'Reader', 'Store'])
	expect(built.solcOutput?.contracts?.[lib]).toHaveProperty('Base')
})
it('preserves a payable constructor and its initialization parameter', () => {
	expect(abi()).toContainEqual(
		expect.objectContaining({
			type: 'constructor',
			stateMutability: 'payable',
			inputs: [expect.objectContaining({ name: 'initial', type: 'uint32' })],
		}),
	)
})
it('keeps receive and fallback payable behavior distinct', () => {
	expect(abi()).toEqual(
		expect.arrayContaining([
			{ type: 'receive', stateMutability: 'payable' },
			{ type: 'fallback', stateMutability: 'nonpayable' },
		]),
	)
})
it('preserves event topic flags in original parameter order', () => {
	expect(abi()).toContainEqual(
		expect.objectContaining({
			type: 'event',
			name: 'Updated',
			anonymous: false,
			inputs: [
				expect.objectContaining({ type: 'address', indexed: true }),
				expect.objectContaining({ type: 'uint32', indexed: false }),
			],
		}),
	)
})
it('exports a custom error used by an entry method', () => {
	expect(abi()).toContainEqual(
		expect.objectContaining({
			type: 'error',
			name: 'Empty',
			inputs: [expect.objectContaining({ name: 'index', type: 'uint32' })],
		}),
	)
})
it('emits both public overloads despite identical names', () => {
	expect(abi()).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ name: 'update', inputs: [] }),
			expect.objectContaining({ name: 'update', inputs: [expect.objectContaining({ type: 'uint32' })] }),
		]),
	)
})
it('expands struct arrays on both sides of an ABI call', () => {
	const tuple = expect.objectContaining({
		type: 'tuple[]',
		components: [
			expect.objectContaining({ type: 'address', name: 'owner' }),
			expect.objectContaining({ type: 'uint32', name: 'count' }),
		],
	})
	expect(abi()).toContainEqual(expect.objectContaining({ name: 'echo', inputs: [tuple], outputs: [tuple] }))
})
it('includes the inherited state getter on the concrete contract', () => {
	expect(abi()).toContainEqual(
		expect.objectContaining({
			name: 'revision',
			stateMutability: 'view',
			outputs: [expect.objectContaining({ type: 'uint32' })],
		}),
	)
})
it('preserves NatSpec notices keyed by canonical function signature', () => {
	expect(built.artifacts['Store']?.userdoc).toMatchObject({
		methods: { 'read()': { notice: 'Returns current revision' } },
	})
})
it('separates deployable code from an interface with the same method', () => {
	expect(built.artifacts['Reader']?.evm).toMatchObject({ bytecode: { object: '' }, deployedBytecode: { object: '' } })
	expect(built.artifacts['Reader']?.abi).toEqual([expect.objectContaining({ name: 'read' })])
})
it('emits distinct nonempty creation and runtime code with source maps', () => {
	const evm = built.artifacts['Store']?.evm
	for (const section of [evm?.bytecode, evm?.deployedBytecode]) {
		expect(section?.object).toMatch(/^(?:[a-f0-9]{2})+$/)
		expect(section?.sourceMap).toMatch(/\d+:\d+:/)
	}
	expect(evm?.bytecode?.object).not.toBe(evm?.deployedBytecode?.object)
})
it('associates every AST with its module and compiler source record', () => {
	expect(Object.keys(built.asts ?? {}).sort()).toEqual([lib, path])
	for (const file of [lib, path]) {
		expect(built.asts?.[file]).toMatchObject({ nodeType: 'SourceUnit', absolutePath: file })
		expect(built.asts?.[file]).toEqual(built.solcOutput?.sources?.[file]?.ast)
		expect(built.solcInput?.sources[file]).toEqual({ content: built.modules[file]?.code })
	}
})
it('raw contract metadata identifies the target and agrees with the public ABI', () => {
	const metadata = JSON.parse(built.solcOutput?.contracts?.[path]?.['Store']?.metadata ?? '{}')
	expect(metadata.settings.compilationTarget).toEqual({ [path]: 'Store' })
	expect(metadata.output.abi).toEqual(abi())
})
it('an ABI-only script build avoids code generation without losing docs', () => {
	const result = project().sync(false, false)
	expect(result.artifacts['Store']?.abi).toEqual(abi())
	expect(result.artifacts['Store']?.userdoc).toEqual(built.artifacts['Store']?.userdoc)
	expect(result.artifacts['Store']?.evm).toBeUndefined()
})
it('entry compilation is reproducible across synchronous and asynchronous consumers', () => {
	const result = project().sync()
	expect(result.artifacts).toEqual(built.artifacts)
	expect(result.solcInput).toEqual(built.solcInput)
	expect(result.solcOutput).toEqual(built.solcOutput)
})
it('recompiling an edited dependency refreshes the inherited ABI without mutating the previous result', async () => {
	const session = project()
	const previous = session.sync(false, false)
	session.sources.set(lib, base.replace('uint32 public revision;', 'uint32 public revision; bool public enabled;'))
	const latest = await session.build(false, false)
	expect(latest.artifacts['Store']?.abi).toContainEqual(expect.objectContaining({ name: 'enabled' }))
	expect(previous.artifacts['Store']?.abi).not.toContainEqual(expect.objectContaining({ name: 'enabled' }))
})
it('switching the entry removes stale imports, ASTs and artifacts together', async () => {
	const session = project()
	session.sync()
	session.sources.set(path, header + 'contract Fresh {}')
	const latest = await session.build()
	expect(Object.keys(latest.modules)).toEqual([path])
	expect(Object.keys(latest.asts ?? {})).toEqual([path])
	expect(Object.keys(latest.artifacts)).toEqual(['Fresh'])
})
it('source errors include the failing dependency location and a corrected file can be rebuilt', async () => {
	const session = project()
	session.sources.set(lib, header + 'contract Base { function broken(')
	await expect(session.build()).rejects.toThrow('Compilation failed')
	expect(session.logger.error.mock.calls.flat()).toContainEqual(
		expect.arrayContaining([
			expect.objectContaining({ type: 'ParserError', sourceLocation: expect.objectContaining({ file: lib }) }),
		]),
	)
	session.sources.set(lib, base)
	expect(session.sync(false, false).artifacts['Store']?.abi).toEqual(abi())
})
it('valid syntax with invalid return types surfaces a type diagnostic', () => {
	const session = project(header + 'contract Wrong { function read() external pure returns(uint) { return true; } }')
	expect(() => session.sync(false, false)).toThrow('Compilation failed')
	expect(session.logger.error.mock.calls.flat()).toContainEqual(
		expect.arrayContaining([
			expect.objectContaining({ type: 'TypeError', sourceLocation: expect.objectContaining({ file: path }) }),
		]),
	)
})
