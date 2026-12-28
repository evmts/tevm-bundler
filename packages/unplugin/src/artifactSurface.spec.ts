import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { adapter } from './testing-utils.adapter.js'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "./Caption.sol";
interface PageReader { function width() external view returns (uint32); }
/// @notice Stores page sizes
contract Page is Caption {
 struct Size { uint32 width; uint32 height; }
 error BadPage(uint32 index);
 event Resized(uint32 indexed page, uint32 width);
 mapping(uint32 page => uint32 width) public widths;
 constructor(uint32 initial) { widths[0] = initial; }
 /// @notice Read a saved size
 function size(uint32 page) external view returns (uint32 width) { return widths[page]; }
 function scale(Size[] calldata sizes) external pure returns (Size[] memory) { return sizes; }
 function resize(uint32 page,uint32 width) external {
   if (width == 0) revert BadPage(page);
   widths[page]=width;
   emit Resized(page,width);
 }
}
contract Preview { function color() external pure returns (string memory) { return "blue"; } }
`
interface Item {
	type: string
	name?: string
}
interface Artifact {
	contractName: string
	abi: Item[]
	userdoc: { notice?: string; methods: Record<string, { notice: string }> }
	evm: { bytecode: { object: string }; deployedBytecode: { object: string } }
}
interface Module {
	artifacts: { Page: Artifact; PageReader: Artifact; Preview: Artifact }
	Page: { name: string; bytecode: string; deployedBytecode: string }
	PageReader: { name: string; bytecode?: string; deployedBytecode?: string }
	Preview: { name: string; bytecode: string }
}
let root: string
let result: Module
let code: string
let persisted: Module['artifacts']
beforeAll(async () => {
	const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
	mkdirSync(tmp, { recursive: true })
	root = mkdtempSync(join(tmp, 'surface-'))
	vi.spyOn(process, 'cwd').mockReturnValue(root)
	writeFileSync(join(root, 'tevm.config.json'), '{}')
	writeFileSync(
		join(root, 'Caption.sol'),
		'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Caption { string public label; }',
	)
	const id = join(root, 'Page.s.sol')
	writeFileSync(id, source)
	const plugin = adapter('vite')
	await plugin.buildStart()
	code = await plugin.load.call({ addWatchFile: vi.fn() }, id)
	const out = join(root, 'page.mjs')
	writeFileSync(out, code)
	result = await import(/* @vite-ignore */ pathToFileURL(out).href)
	const cache = join(root, '.tevm', 'Page.s.sol')
	await vi.waitFor(
		() => expect(JSON.parse(readFileSync(join(cache, 'metadata.json'), 'utf8'))).toHaveProperty('artifactsHash'),
		{ timeout: 5000 },
	)
	persisted = JSON.parse(readFileSync(join(cache, 'artifacts.json'), 'utf8')).artifacts
}, 60000)
afterAll(() => {
	vi.restoreAllMocks()
	if (root) rmSync(root, { recursive: true, force: true })
})
const member = (name: string) => result.artifacts.Page.abi.find((item) => item.name === name)
it('publishes precisely the named entry declarations plus the raw artifact table', () => {
	expect(
		Object.keys(result)
			.filter((k) => k !== 'default')
			.sort(),
	).toEqual(['Page', 'PageReader', 'Preview', 'artifacts'])
	expect(Object.keys(result.artifacts).sort()).toEqual(['Page', 'PageReader', 'Preview'])
})
it('the emitted artifact table equals the complete serialized cache record', () => {
	expect(result.artifacts).toEqual(persisted)
})
it('the concrete runtime and artifact table associate the same creation bytes with each name', () => {
	for (const name of ['Page', 'Preview'] as const) {
		expect(result[name].name).toBe(result.artifacts[name].contractName)
		expect(result[name].bytecode).toBe(`0x${result.artifacts[name].evm.bytecode.object}`)
	}
	expect(result.Page.bytecode).not.toBe(result.Preview.bytecode)
})
it('the deployed runtime is mapped to the deployed bytecode field rather than constructor code', () => {
	expect(result.Page.deployedBytecode).toBe(`0x${result.artifacts.Page.evm.deployedBytecode.object}`)
	expect(result.Page.deployedBytecode).not.toBe(result.Page.bytecode)
})
it('an interface retains an ABI without exposing empty deployment bytes', () => {
	expect(result.PageReader.name).toBe('PageReader')
	expect(result.PageReader.bytecode).toBeUndefined()
	expect(result.PageReader.deployedBytecode).toBeUndefined()
	expect(result.artifacts.PageReader.abi).toMatchObject([{ name: 'width', stateMutability: 'view' }])
})
it('an inherited getter enters the child artifact without exporting the base module', () => {
	expect(member('label')).toMatchObject({ type: 'function', inputs: [], outputs: [{ type: 'string' }] })
	expect(result.artifacts).not.toHaveProperty('Caption')
})
it('a second concrete contract keeps its independent method table', () => {
	expect(result.artifacts.Preview.abi).toMatchObject([
		{ name: 'color', stateMutability: 'pure', outputs: [{ type: 'string' }] },
	])
	expect(member('color')).toBeUndefined()
})
it('the constructor remains distinct from ordinary callable functions', () => {
	expect(result.artifacts.Page.abi.filter((i) => i.type === 'constructor')).toMatchObject([
		{ stateMutability: 'nonpayable', inputs: [{ name: 'initial', type: 'uint32' }] },
	])
})
it('named mapping key and value descriptors survive export', () => {
	expect(member('widths')).toMatchObject({
		inputs: [{ name: 'page', type: 'uint32' }],
		outputs: [{ name: 'width', type: 'uint32' }],
	})
})
it('an array of structs preserves component names and order in both directions', () => {
	const tuple = {
		type: 'tuple[]',
		components: [
			{ name: 'width', type: 'uint32' },
			{ name: 'height', type: 'uint32' },
		],
	}
	expect(member('scale')).toMatchObject({ inputs: [tuple], outputs: [tuple], stateMutability: 'pure' })
})
it('event index markers remain attached to the correct positional arguments', () => {
	expect(member('Resized')).toMatchObject({
		type: 'event',
		anonymous: false,
		inputs: [
			{ name: 'page', indexed: true },
			{ name: 'width', indexed: false },
		],
	})
})
it('custom error arguments retain their ABI type and name', () => {
	expect(member('BadPage')).toMatchObject({ type: 'error', inputs: [{ name: 'index', type: 'uint32' }] })
})
it('named returns remain distinct from input names for view methods', () => {
	expect(member('size')).toMatchObject({
		stateMutability: 'view',
		inputs: [{ name: 'page' }],
		outputs: [{ name: 'width' }],
	})
})
it('contract-level documentation survives the artifact projection and generated module', () => {
	expect(result.artifacts.Page.userdoc.notice).toBe('Stores page sizes')
	expect(code).toContain(' * Stores page sizes')
})
it('method documentation is attached to the canonical overload signature', () => {
	expect(result.artifacts.Page.userdoc.methods['size(uint32)']?.notice).toBe('Read a saved size')
	expect(code).toContain('@property size(uint32) Read a saved size')
})
