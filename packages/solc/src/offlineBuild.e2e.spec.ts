import { beforeAll, expect, it } from 'vitest'
import {
	type Solc,
	type SolcInputDescription,
	type SolcOutput,
	type SolcOutputSelection,
	solcCompile,
} from './index.js'
import { artifact, file, input, local, source } from './testing-utils.local.js'

let compiler: Solc
beforeAll(async () => {
	compiler = await local()
})
const body = 'contract Entry { function total() external pure returns(uint) {return 7;} }'
const build: SolcOutputSelection = { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } }
it('a parse-only AST can feed a separate ABI build', () => {
	const parsed = compiler.compile(input(body, { '*': { '': ['ast'] } }, { stopAfter: 'parsing' }))
	const request: SolcInputDescription<'SolidityAST'> = {
		language: 'SolidityAST',
		sources: { [file]: { ast: parsed.sources[file]!.ast } },
		settings: { experimental: true, outputSelection: { '*': { '*': ['abi'] } } },
	}
	const rebuilt = artifact(compiler.compile(request))
	expect(rebuilt.abi).toMatchObject([{ name: 'total', outputs: [{ type: 'uint256' }] }])
	expect(rebuilt.abi).toEqual(artifact(compiler.compile(input(body))).abi)
})
it('literal metadata reconstructs the dependency graph for a callback-free rebuild', () => {
	const request = input(
		'import "./Base.sol"; contract Entry is Base {}',
		{ '*': { '*': ['metadata', 'abi'] } },
		{ metadata: { useLiteralContent: true } },
	)
	const result = compiler.compile(request, {
		import: () => ({ contents: source('contract Base {bool public ready;}') }),
	})
	const metadata = JSON.parse(artifact(result).metadata)
	const sources = Object.fromEntries(
		Object.entries(metadata.sources as Record<string, { content: string }>).map(([name, item]) => [
			name,
			{ content: item.content },
		]),
	)
	expect(Object.keys(sources).sort()).toEqual(['Base.sol', file])
	const rebuilt = compiler.compile({ ...request, sources })
	expect(artifact(rebuilt).abi).toEqual(artifact(result).abi)
	expect(artifact(rebuilt).abi).toMatchObject([{ name: 'ready' }])
})
it('a library link map identifies the address inserted during a second build', () => {
	const request = input(
		'import "./Lib.sol"; contract Entry { function value() external pure returns(uint){return Lib.value();} }',
		{ '*': { '*': ['evm.bytecode.object', 'evm.bytecode.linkReferences'] } },
	)
	request.sources['Lib.sol'] = {
		content: source('library Lib { function value() external pure returns(uint){return 2;} }'),
	}
	const unresolved = artifact(compiler.compile(request)).evm.bytecode
	const refs = unresolved.linkReferences['Lib.sol']!['Lib']!
	expect(refs).toHaveLength(1)
	const address = '1234567890123456789012345678901234567890'
	request.settings!.libraries = { 'Lib.sol': { Lib: `0x${address}` } }
	const linked = artifact(compiler.compile(request)).evm.bytecode
	expect(linked.linkReferences).toEqual({})
	for (const { start, length } of refs) {
		expect(length).toBe(20)
		expect(linked.object.slice(start * 2, (start + length) * 2)).toBe(address)
	}
})
it('a remapped transitive callback graph is reproducible with inlined source units', () => {
	const request = input('import "pkg/Base.sol"; contract Entry is Base {}', build, { remappings: ['pkg/=vendor/'] })
	const units: Record<string, string> = {
		'vendor/Base.sol': source('import "./Data.sol"; contract Base is Data {}'),
		'vendor/Data.sol': source('contract Data { uint public rows; }'),
	}
	const reads: string[] = []
	const result = compiler.compile(request, {
		import: (path) => {
			reads.push(path)
			return { contents: units[path]! }
		},
	})
	expect(reads).toEqual(['vendor/Base.sol', 'vendor/Data.sol'])
	for (const [path, content] of Object.entries(units)) request.sources[path] = { content }
	const inlined = solcCompile(compiler, request)
	expect(artifact(inlined).abi).toMatchObject([{ name: 'rows' }])
	expect(artifact(inlined).evm.bytecode.object).toBe(artifact(result).evm.bytecode.object)
})
it('an edit suggested by a source range allows the rejected unit to compile', () => {
	const request = input('contract Entry { Unknown public count; }')
	const location = compiler.compile(request).errors!.find((e) => e.severity === 'error')!.sourceLocation!
	const unit = request.sources[location.file]!
	if (!('content' in unit)) throw new Error('expected source text')
	const { content } = unit
	expect(content.slice(location.start, location.end)).toBe('Unknown')
	request.sources[location.file] = {
		content: `${content.slice(0, location.start)}uint64${content.slice(location.end)}`,
	}
	expect(artifact(compiler.compile(request)).abi).toMatchObject([{ name: 'count', outputs: [{ type: 'uint64' }] }])
})
it('one import shared by a diamond contributes one inherited getter', () => {
	const units: Record<string, string> = {
		'Left.sol': 'contract Left is Shared {}',
		'Right.sol': 'contract Right is Shared {}',
		'Shared.sol': 'contract Shared { uint public counter; }',
	}
	const request = input('import "./Left.sol"; import "./Right.sol"; contract Entry is Left, Right {}', build)
	const result = compiler.compile(request, {
		import: (path) => ({ contents: source((path === 'Shared.sol' ? '' : 'import "./Shared.sol"; ') + units[path]) }),
	})
	expect(Object.keys(result.sources).sort()).toEqual(['Entry.sol', 'Left.sol', 'Right.sol', 'Shared.sol'])
	expect(artifact(result).abi).toMatchObject([{ name: 'counter' }])
	expect(artifact(result).evm.deployedBytecode.object).not.toBe('')
})
it('the same name in two source units remains selectable by source and contract', () => {
	const request = input(body, build)
	request.sources['other/Entry.sol'] = { content: source('contract Entry { bool public available; }') }
	const result = compiler.compile(request)
	expect(artifact(result).abi).toMatchObject([{ name: 'total' }])
	expect(artifact(result, 'Entry', 'other/Entry.sol').abi).toMatchObject([{ name: 'available' }])
	request.settings = { outputSelection: { 'other/Entry.sol': { Entry: ['abi'] } } }
	expect(compiler.compile(request).contracts).toEqual({
		'other/Entry.sol': { Entry: { abi: artifact(result, 'Entry', 'other/Entry.sol').abi } },
	})
})
it('the IR and legacy backends produce the same public interface and usable runtime code', () => {
	const first = artifact(compiler.compile(input(body, build)))
	const second = artifact(
		compiler.compile(input(body, build, { viaIR: true, optimizer: { enabled: true, runs: 200 } })),
	)
	expect(second.abi).toEqual(first.abi)
	expect(second.evm.deployedBytecode.object).toMatch(/^[0-9a-f]+$/)
	expect(second.evm.deployedBytecode.object).not.toBe(first.evm.deployedBytecode.object)
})
it('raw and structured adapters agree on Yul objects with a named entry', () => {
	const request: SolcInputDescription<'Yul'> = {
		language: 'Yul',
		sources: { 'Item.yul': { content: 'object "Item" { code { mstore(0, 42) return(0, 32) } }' } },
		settings: { outputSelection: { '*': { '*': ['evm.bytecode.object'] } } },
	}
	const raw: SolcOutput = JSON.parse(compiler.compile(JSON.stringify(request)))
	const structured = compiler.compile(request)
	expect(artifact(raw, 'Item', 'Item.yul').evm.bytecode.object).toMatch(/^[0-9a-f]+$/)
	expect(raw).toEqual(structured)
})
it('storage layout ids resolve back to declarations in the corresponding source AST', () => {
	const request = input('import "./Base.sol"; contract Entry is Base {bool enabled;}', {
		'*': { '': ['ast'], '*': ['storageLayout'] },
	})
	request.sources['Base.sol'] = { content: source('contract Base {uint amount;}') }
	const result = compiler.compile(request)
	const declarations = Object.values(result.sources).flatMap((s) =>
		s.ast.nodes.flatMap((n) =>
			n.nodeType === 'ContractDefinition' ? n.nodes.filter((node) => node.nodeType === 'VariableDeclaration') : [],
		),
	)
	const rows = artifact(result).storageLayout.storage
	expect(rows.map((r) => r.label)).toEqual(['amount', 'enabled'])
	for (const row of rows) expect(declarations.find((d) => d.id === row.astId)?.name).toBe(row.label)
})
