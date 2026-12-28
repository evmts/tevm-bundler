import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fao } from './fao.js'
import { adapter, type NativeResolve, native } from './testing-utils.adapter.js'

const root = process.cwd()
const sibling = join(dirname(root), 'gallery')
const args = {
	path: '@art/Entry.sol',
	importer: join(sibling, 'index.ts'),
	resolveDir: sibling,
	namespace: 'preview',
	kind: 'dynamic-import',
}
const contract = { ...args, path: 'tevm/contract' }
const result = { path: join(root, 'art', 'Entry.sol'), namespace: 'file', external: false, errors: [] }
const resolve = vi.fn<NativeResolve>()
const fixture = () => native(resolve)
beforeEach(() => {
	resolve.mockReset().mockResolvedValue(result)
	vi.spyOn(fao, 'existsSync').mockImplementation((path) => path === `${result.path}.js`)
})
afterEach(() => {
	vi.restoreAllMocks()
})
it('a single native hook handles script imports, with no overlap with the package resolver', () => {
	const { hooks, sidecar } = fixture()
	expect(hooks.filter((h) => h.filter.test('View.s.sol'))).toEqual([sidecar])
})
it('native hooks leave query imports and declaration files to other loaders', () => {
	const { hooks } = fixture()
	for (const id of ['View.sol?url', 'View.sol.d.ts', 'View.sol#raw', '@tevm/contract/utils']) {
		expect(hooks.some((h) => h.filter.test(id))).toBe(false)
	}
})
it('the generic esbuild hook does not invoke an available Rollup-style resolver', async () => {
	const host = vi.fn()
	const p = adapter('esbuild')
	expect(await p.resolveId.call({ resolve: host }, args.path, args.importer)).toBeNull()
	expect(host).not.toHaveBeenCalled()
})
it('native Solidity delegation forwards the original directory, importer, kind and namespace', async () => {
	await fixture().sidecar.invoke(args)
	expect(resolve).toHaveBeenCalledExactlyOnceWith(args.path, {
		importer: args.importer,
		resolveDir: sibling,
		kind: 'dynamic-import',
		namespace: 'preview',
		pluginData: expect.any(Symbol),
	})
})
it('the replacement is based on the resolved file rather than its alias spelling', async () => {
	expect(await fixture().sidecar.invoke(args)).toStrictEqual({ path: `${result.path}.js` })
	expect(fao.existsSync).not.toHaveBeenCalledWith(`${args.path}.js`)
})
it('user plugin data does not prevent native resolution and remains untouched', async () => {
	const pluginData = Object.freeze({ source: 'preview' })
	const original = Object.freeze({ ...args, pluginData })
	expect(await fixture().sidecar.invoke(original)).toEqual({ path: `${result.path}.js` })
	expect(resolve.mock.calls[0]?.[1].pluginData).not.toBe(pluginData)
	expect(original.pluginData).toBe(pluginData)
})
it('a virtual namespace result is left to its owning plugin without sidecar probes', async () => {
	resolve.mockResolvedValue({ ...result, namespace: 'generated' })
	expect(await fixture().sidecar.invoke(args)).toBeUndefined()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('an already redirected JavaScript target does not acquire another extension', async () => {
	resolve.mockResolvedValue({ ...result, path: `${result.path}.js` })
	expect(await fixture().sidecar.invoke(args)).toBeUndefined()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('a failed native lookup can be retried on the same build after the resolver recovers', async () => {
	const issue = new Error('build deferred')
	resolve.mockRejectedValueOnce(issue)
	const { sidecar } = fixture()
	await expect(sidecar.invoke(args)).rejects.toBe(issue)
	expect(await sidecar.invoke(args)).toEqual({ path: `${result.path}.js` })
})
it('external results and diagnostics short-circuit file probing', async () => {
	resolve
		.mockResolvedValueOnce({ ...result, external: true })
		.mockResolvedValueOnce({ ...result, errors: [{ text: 'missing' }] })
	const { sidecar } = fixture()
	await sidecar.invoke(args)
	await sidecar.invoke(args)
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('the Solidity recursion marker also protects native package resolution', async () => {
	const hooks = fixture()
	await hooks.sidecar.invoke(args)
	expect(await hooks.contract.invoke({ ...contract, pluginData: resolve.mock.calls[0]![1].pluginData })).toBeUndefined()
	expect(resolve).toHaveBeenCalledTimes(1)
})
it('unrelated symbol metadata is not mistaken for a nested package lookup', async () => {
	expect(await fixture().contract.invoke({ ...contract, pluginData: Symbol('preview') })).toBe(result)
})
it('a native package entry with no importer searches from the project directory', async () => {
	await fixture().contract.invoke({ ...contract, importer: '' })
	expect(resolve).toHaveBeenCalledExactlyOnceWith(
		contract.path,
		expect.objectContaining({ importer: '', resolveDir: root }),
	)
})
it('the package delegate preserves require-call conditions for CommonJS consumers', async () => {
	await fixture().contract.invoke({ ...contract, kind: 'require-call' })
	expect(resolve).toHaveBeenCalledExactlyOnceWith(
		contract.path,
		expect.objectContaining({ importer: args.importer, kind: 'require-call', namespace: args.namespace }),
	)
})
it('a resolved non-file contract export retains the host namespace and suffix', async () => {
	const value = { ...result, path: 'contract-runtime', namespace: 'virtual', suffix: '?client', sideEffects: false }
	resolve.mockResolvedValue(value)
	expect(await fixture().contract.invoke(contract)).toBe(value)
})
it('a dependency under a sibling package does not inherit the project contract resolution', async () => {
	expect(
		await fixture().contract.invoke({ ...contract, importer: join(sibling, 'node_modules', 'widget', 'view.js') }),
	).toBeUndefined()
	expect(resolve).not.toHaveBeenCalled()
})
it('a native runtime resolver rejection is propagated intact', async () => {
	const issue = new Error('package lookup deferred')
	resolve.mockRejectedValue(issue)
	await expect(fixture().contract.invoke(contract)).rejects.toBe(issue)
})
it('different build objects retain their own native resolver closures', async () => {
	const first = fixture()
	const second = native(async () => ({ ...result, path: 'two.sol' }))
	expect(await second.sidecar.invoke(args)).toBeUndefined()
	expect(await first.sidecar.invoke(args)).toEqual({ path: `${result.path}.js` })
	expect(resolve).toHaveBeenCalledTimes(1)
})
it('native resolution picks a newly added higher-priority runtime without reinstalling hooks', async () => {
	const { sidecar } = fixture()
	expect(await sidecar.invoke(args)).toEqual({ path: `${result.path}.js` })
	vi.mocked(fao.existsSync).mockImplementation((path) => [`${result.path}.ts`, `${result.path}.js`].includes(path))
	expect(await sidecar.invoke(args)).toEqual({ path: `${result.path}.ts` })
})
