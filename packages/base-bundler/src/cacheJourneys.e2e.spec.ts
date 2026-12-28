import { afterEach, beforeEach, expect, it } from 'vitest'
import { project } from './testing-utils.project.js'

let p: ReturnType<typeof project>
const body = 'contract Entry { function count() external pure returns (uint256) { return 42; } }'
beforeEach(() => {
	p = project()
	p.write(body)
})
afterEach(async () => {
	await p.dispose()
})
it('one cold ESM compile supplies JS, TypeScript, and declaration consumers', async () => {
	const params = [p.entry, p.root, true, true] as const
	const esm = await p.open().resolveEsmModule(...params)
	await p.drain()
	const cjs = p.open().resolveCjsModuleSync(...params)
	const ts = await p.open().resolveTsModule(...params)
	const dts = p.open().resolveDtsSync(...params)
	expect(p.builds()).toBe(1)
	expect(esm.code).toContain('export const Entry =')
	expect(cjs.code).toContain('module.exports.Entry =')
	expect(ts.code).toContain(' as const')
	expect(dts.code).toContain('export const Entry: Contract')
	for (const result of [esm, cjs, ts, dts]) {
		expect(result.code).toContain('count(')
		expect(result.asts?.[p.entry]?.nodeType).toBe('SourceUnit')
		expect(result.solcOutput).toEqual(esm.solcOutput)
	}
	expect(p.errors).toEqual([])
})
it('switching package imports refreshes generated JavaScript without recompiling', async () => {
	const params = [p.entry, p.root, false, false] as const
	const old = p.open().resolveEsmModuleSync(...params)
	const next = await p.open('tevm/contract').resolveEsmModule(...params)
	await p.drain()
	expect(old.code).toContain("from '@tevm/contract'")
	expect(next.code).toContain("from 'tevm/contract'")
	expect(p.cache.readMjsSync(p.entry)).toBe(next.code)
	expect(p.builds()).toBe(1)
})
it('switching the declaration type import leaves the runtime file intact', async () => {
	const params = [p.entry, p.root, false, true] as const
	const esm = p.open().resolveEsmModuleSync(...params)
	const dts = await p.open('tevm/contract').resolveDts(...params)
	await p.drain()
	expect(p.cache.readDtsSync(p.entry)).toBe(dts.code)
	expect(dts.code).toContain("import type { Contract } from 'tevm/contract'")
	expect(p.cache.readMjsSync(p.entry)).toBe(esm.code)
	expect(p.builds()).toBe(1)
})
it('a relative alias reads the record originally published for an absolute path', async () => {
	const first = p.open().resolveDtsSync(p.entry, p.root, true, false)
	const second = await p.open().resolveDts('./Entry.sol', p.root, true, false)
	expect(second.code).toBe(first.code)
	expect(Object.keys(second.modules)).toEqual([p.entry])
	expect(p.builds()).toBe(1)
})
it('replacing a contract removes the old export from both published files', async () => {
	const args = [p.entry, p.root, false, false] as const
	p.open().resolveEsmModuleSync(...args)
	p.open().resolveDtsSync(...args)
	p.write('contract Updated { uint256 public value; }')
	const dts = await p.open().resolveDts(...args)
	await p.drain()
	const esm = p.open().resolveEsmModuleSync(...args)
	expect(p.builds()).toBe(2)
	expect(p.cache.readDtsSync(p.entry)).toBe(dts.code)
	expect(p.cache.readMjsSync(p.entry)).toBe(esm.code)
	for (const code of [dts.code, esm.code]) {
		expect(code).toContain('export const Updated')
		expect(code).not.toContain('export const Entry')
	}
})
it('an invalid intermediate revision cannot hide a later valid ABI', async () => {
	const args = [p.entry, p.root, false, false] as const
	p.open().resolveEsmModuleSync(...args)
	p.write('contract Entry { function missing(')
	await expect(p.open().resolveEsmModule(...args)).rejects.toThrow()
	p.write('contract Entry { bool public recovered; }')
	const next = p.open().resolveEsmModuleSync(...args)
	expect(next.code).toContain('recovered(')
	expect(next.code).not.toContain('count(')
	const before = p.builds()
	expect((await p.open().resolveEsmModule(...args)).code).toBe(next.code)
	expect(p.builds()).toBe(before)
})
it('a dependency-only ABI edit reaches declarations through inherited methods', async () => {
	p.write('contract Base { bool public oldFlag; }', 'Base.sol')
	p.write('import {Base} from "./Base.sol"; contract Entry is Base {}')
	const args = [p.entry, p.root, false, false] as const
	expect(p.open().resolveDtsSync(...args).code).toContain('oldFlag(')
	p.write('contract Base { bool public newFlag; }', 'Base.sol')
	const fresh = await p.open().resolveDts(...args)
	await p.drain()
	expect(fresh.code).toContain('newFlag(')
	expect(fresh.code).not.toContain('oldFlag(')
	expect(p.cache.readDtsSync(p.entry)).toBe(fresh.code)
	expect(p.builds()).toBe(2)
})
it('an import switch replaces the graph and no longer tracks the old source', async () => {
	p.write('contract A { uint public first; }', 'A.sol')
	const b = p.write('contract B { uint public second; }', 'B.sol')
	p.write('import "./A.sol"; contract Entry is A {}')
	const args = [p.entry, p.root, true, false] as const
	p.open().resolveTsModuleSync(...args)
	p.write('import "./B.sol"; contract Entry is B {}')
	const current = await p.open().resolveTsModule(...args)
	await p.drain()
	expect(Object.keys(current.modules).sort()).toEqual([b, p.entry].sort())
	expect(current.modules[p.entry]?.importedIds).toEqual([b])
	p.write('contract A { uint public obsolete; }', 'A.sol')
	const next = p.open().resolveTsModuleSync(...args)
	expect(next.code).toBe(current.code)
	expect(next.code).toContain('second(')
	expect(p.builds()).toBe(2)
})
it('NatSpec edits refresh both documentation projections without an ABI change', async () => {
	const args = [p.entry, p.root, false, false] as const
	p.write(`/// @notice First label\n${body}`)
	expect(p.open().resolveDtsSync(...args).code).toContain('First label')
	p.write(`/// @notice New label\n${body}`)
	const next = await p.open().resolveEsmModule(...args)
	await p.drain()
	expect(next.code).toContain('New label')
	const dts = p.open().resolveDtsSync(...args)
	expect(dts.code).toContain('@notice New label')
	expect(dts.code).not.toContain('First label')
	expect(p.builds()).toBe(2)
})
it('switching back to bytecode after ABI-only output restores executable data', async () => {
	const args = [p.entry, p.root, false] as const
	const first = p.open().resolveEsmModuleSync(...args, true)
	const abi = await p.open().resolveEsmModule(...args, false)
	await p.drain()
	expect(abi.code).not.toContain('"bytecode": "0x')
	const restored = p.open().resolveEsmModuleSync(...args, true)
	expect(restored.code).toContain('"bytecode": "0x')
	expect(restored.code).toBe(first.code)
	expect(p.builds()).toBe(3)
})
it('debug-only configuration changes preserve a reusable artifact', async () => {
	const args = [p.entry, p.root, true, true] as const
	const first = p.open('@tevm/contract', { debug: false }).resolveCjsModuleSync(...args)
	const next = await p.open('@tevm/contract', { debug: true }).resolveCjsModule(...args)
	expect(p.builds()).toBe(1)
	expect(next.code).toBe(first.code)
	expect(next.solcOutput?.contracts?.[p.entry]?.['Entry']?.abi).toMatchObject([{ name: 'count' }])
})
it('concurrent mixed format readers share artifacts while repairing distinct sidecars', async () => {
	const args = [p.entry, p.root, false, true] as const
	p.open().resolveCjsModuleSync(...args)
	const [dts, esm] = await Promise.all([p.open().resolveDts(...args), p.open().resolveEsmModule(...args)])
	await p.drain()
	expect(p.cache.readDtsSync(p.entry)).toBe(dts.code)
	expect(p.cache.readMjsSync(p.entry)).toBe(esm.code)
	expect(p.errors).toEqual([])
	expect(p.builds()).toBe(1)
})
