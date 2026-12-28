import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fao } from './fao.js'
import { adapter, type HostResolve } from './testing-utils.adapter.js'

const root = process.cwd()
const importer = join(root, 'ui', 'entry.ts')
const sibling = join(dirname(root), 'widgets', 'entry.ts')
const source = join(root, 'contracts', 'Gallery.sol')
const entry = '@tevm/contract'
const files = new Set<string>()
const webpack = adapter('webpack')
const rspack = adapter('rspack')
const rollup = adapter('rollup')
const vite = adapter('vite')
const route = (id: string) => webpack.resolveId.call({}, id, importer)
beforeEach(() => {
	files.clear()
	vi.spyOn(fao, 'existsSync').mockImplementation((path) => files.has(String(path)))
})
afterEach(() => {
	vi.restoreAllMocks()
})

it('runs before ordinary host transforms so Solidity never reaches the javascript parser first', () => {
	expect(rollup.enforce).toBe('pre')
})
it('TypeScript wins over all installed JavaScript formats', async () => {
	for (const ext of ['cjs', 'mjs', 'js', 'ts']) files.add(`${source}.${ext}`)
	expect(await route(source)).toBe(`${source}.ts`)
})
it('the conventional JavaScript suffix wins over explicit module formats', async () => {
	for (const ext of ['mjs', 'cjs', 'js']) files.add(`${source}.${ext}`)
	expect(await route(source)).toBe(`${source}.js`)
})
it('the ESM runtime wins a tie with a CommonJS runtime', async () => {
	files.add(`${source}.cjs`)
	files.add(`${source}.mjs`)
	expect(await route(source)).toBe(`${source}.mjs`)
})
it('sidecar lookup stops probing after the first match', async () => {
	files.add(`${source}.js`)
	await route(source)
	expect(vi.mocked(fao.existsSync).mock.calls).toEqual([[`${source}.ts`], [`${source}.js`]])
})
it('loading and resolution see a runtime installed between builds', async () => {
	expect(webpack.loadInclude(source)).toBe(true)
	expect(await route(source)).toBeNull()
	files.add(`${source}.mjs`)
	expect(webpack.loadInclude(source)).toBe(false)
	expect(await route(source)).toBe(`${source}.mjs`)
})
it('removing a preferred runtime exposes the remaining executable, then the source', async () => {
	files.add(`${source}.ts`)
	files.add(`${source}.cjs`)
	expect(await route(source)).toBe(`${source}.ts`)
	files.delete(`${source}.ts`)
	expect(await route(source)).toBe(`${source}.cjs`)
	files.clear()
	expect(webpack.loadInclude(source)).toBe(true)
})
it('a declaration cannot shadow the only CommonJS implementation', async () => {
	files.add(`${source}.d.ts`)
	files.add(`${source}.cjs`)
	expect(await route(source)).toBe(`${source}.cjs`)
})
it('script sidecars use the full double extension', async () => {
	const script = source.replace('.sol', '.s.sol')
	files.add(`${source}.ts`)
	files.add(`${script}.mjs`)
	expect(await route(script)).toBe(`${script}.mjs`)
})
it('a neighboring declaration map and source map do not suppress compilation', async () => {
	files.add(`${source}.d.ts.map`)
	files.add(`${source}.js.map`)
	expect(webpack.loadInclude(source)).toBe(true)
	expect(await route(source)).toBeNull()
})
it('a sibling runtime with a shared basename does not replace an unrelated directory entry', async () => {
	files.add(join(root, 'ui', 'Gallery.sol.ts'))
	expect(await route(source)).toBeNull()
})
it('rspack resolves a parent-relative path against the actual importer directory', async () => {
	files.add(`${source}.js`)
	expect(await rspack.resolveId.call({}, '../contracts/Gallery.sol', importer)).toBe(`${source}.js`)
})
it('a relative importer cannot establish a fallback resolution base', async () => {
	expect(await rspack.resolveId.call({}, './Gallery.sol', 'ui/index.ts')).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('unresolved relative entries wait for the host when there is no importer', async () => {
	expect(await webpack.resolveId.call(undefined, './Gallery.sol')).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('a hostless absolute path keeps spaces and Unicode in its runtime path', async () => {
	const id = join(root, 'Galería 2', 'Écran.sol')
	files.add(`${id}.ts`)
	expect(await rspack.resolveId.call(undefined, id)).toBe(`${id}.ts`)
})
it('a scoped package name cannot be mistaken for a sibling file in webpack', async () => {
	expect(await route('@art/Gallery.sol')).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('host alias resolution takes precedence over a matching importer-local runtime', async () => {
	files.add(join(root, 'ui', 'Gallery.sol.ts'))
	files.add(`${source}.mjs`)
	const resolve: HostResolve = async () => ({ id: source })
	expect(await vite.resolveId.call({ resolve }, './Gallery.sol', importer)).toBe(`${source}.mjs`)
})
it('an unresolved absolute host request does not fall back to a coincident sidecar', async () => {
	files.add(`${source}.ts`)
	expect(await rollup.resolveId.call({ resolve: async () => null }, source, importer)).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('a host marked relative external bypasses local runtime probing', async () => {
	const resolve: HostResolve = async () => ({ id: source, external: 'relative' })
	expect(await rollup.resolveId.call({ resolve }, source, importer)).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('a resolved virtual query belongs to the host rather than a second sidecar lookup', async () => {
	const resolve: HostResolve = async () => ({ id: `${source}?module` })
	expect(await vite.resolveId.call({ resolve }, source, importer)).toBeNull()
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('resolver options preserve custom metadata and force skipSelf without mutating the caller', async () => {
	const opts = Object.freeze({ skipSelf: false, custom: { build: 'client' }, isEntry: true })
	const resolve = vi.fn<HostResolve>().mockResolvedValue(null)
	await rollup.resolveId.call({ resolve }, 'Gallery.sol', undefined, opts)
	expect(resolve).toHaveBeenCalledExactlyOnceWith('Gallery.sol', undefined, { ...opts, skipSelf: true })
	expect(opts.skipSelf).toBe(false)
})
it('a host solver exception propagates without loading an alternate runtime', async () => {
	const issue = new Error('resolution deferred')
	const resolve = vi.fn<HostResolve>().mockRejectedValue(issue)
	await expect(vite.resolveId.call({ resolve }, source, importer)).rejects.toBe(issue)
	expect(fao.existsSync).not.toHaveBeenCalled()
})
it('already redirected imports do not re-enter a host resolver', async () => {
	const resolve = vi.fn<HostResolve>()
	expect(await rollup.resolveId.call({ resolve }, `${source}.js`, importer)).toBeNull()
	expect(resolve).not.toHaveBeenCalled()
})
it('two importers can map the same alias to different runtime formats on one adapter', async () => {
	const other = join(root, 'preview', 'Gallery.sol')
	files.add(`${source}.ts`)
	files.add(`${other}.js`)
	const resolve: HostResolve = async (_, from) => ({ id: from === importer ? source : other })
	const outputs = await Promise.all(
		[importer, sibling].map((from) => vite.resolveId.call({ resolve }, '@art/Gallery.sol', from)),
	)
	expect(outputs).toEqual([`${source}.ts`, `${other}.js`])
})
it('an entry request without importer resolves the runtime relative to the project manifest', async () => {
	const resolve = vi.fn<HostResolve>().mockResolvedValue({ id: 'local' })
	expect(await rollup.resolveId.call({ resolve }, entry)).toEqual({ id: 'local' })
	expect(resolve).toHaveBeenCalledExactlyOnceWith(entry, join(root, 'package.json'), { skipSelf: true })
})
it('an external contract result retains all host metadata and is returned unchanged', async () => {
	const value = { id: 'runtime', external: true, meta: { mode: 'client' } }
	expect(await vite.resolveId.call({ resolve: async () => value }, entry, sibling)).toBe(value)
})
it('a contract resolver failure is preserved rather than replaced by a local fallback', async () => {
	const error = new Error('manifest unavailable')
	await expect(
		vite.resolveId.call({ resolve: vi.fn<HostResolve>().mockRejectedValue(error) }, entry, sibling),
	).rejects.toBe(error)
})
it('the no-host entry fallback agrees with project-local Node package resolution', async () => {
	expect(await rspack.resolveId.call(undefined, entry)).toBe(createRequire(join(root, 'package.json')).resolve(entry))
})
it('a backslash-separated dependency importer keeps its own runtime', async () => {
	const resolve = vi.fn<HostResolve>()
	expect(await vite.resolveId.call({ resolve }, entry, 'C:\\project\\node_modules\\ui\\Widget.sol')).toBeNull()
	expect(resolve).not.toHaveBeenCalled()
})
it('a dependency-like name is still an ordinary sibling project', async () => {
	const resolve = vi.fn<HostResolve>().mockResolvedValue({ id: 'shared' })
	const from = join(dirname(root), 'node_modules_examples', 'Widget.sol')
	expect(await vite.resolveId.call({ resolve }, entry, from)).toEqual({ id: 'shared' })
})
it('relative in-project importers retain the usual package resolution context', async () => {
	const resolve = vi.fn<HostResolve>()
	expect(await rollup.resolveId.call({ resolve }, entry, 'src/Widget.sol')).toBeNull()
	expect(resolve).not.toHaveBeenCalled()
})
