import { join } from 'node:path'
import type { FileAccessObject } from '@tevm/base-bundler'
import { fail, succeed } from 'effect/Effect'
import solc from 'solc'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fao } from './fao.js'
import { type Adapter, adapter } from './testing-utils.adapter.js'

type Output = { code: string; modules: Record<string, { id: string }> }
type Compile = (files: FileAccessObject, id: string, dir: string, ast: boolean, bytecode: boolean) => Promise<Output>
const mocks = vi.hoisted(() => ({
	config: vi.fn(),
	cache: vi.fn(),
	contract: vi.fn(),
	compiler: vi.fn(),
	factory: vi.fn(),
	compile: vi.fn<Compile>(),
}))
vi.mock('@tevm/config', () => ({ loadConfig: mocks.config, defaultConfig: { cacheDir: 'default' } }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: mocks.cache }))
vi.mock('@tevm/base-bundler', () => ({ getContractPath: mocks.contract, bundler: mocks.factory }))
vi.mock('@tevm/solc', async (importOriginal) => ({
	...(await importOriginal<typeof import('@tevm/solc')>()),
	createSolc: mocks.compiler,
}))

const a = 'One.sol'
const b = 'Two.sol'
const script = 'Main.s.sol'
const root = process.cwd()
const cfg = { cacheDir: join(root, 'compile-cache') }
const output = (...ids: string[]): Output => ({
	code: 'export const value=1',
	modules: Object.fromEntries(ids.map((id, index) => [`m${index}`, { id }])),
})
const ctx = () => ({ addWatchFile: vi.fn<(id: string) => void>() })
const start = async (plugin = adapter('rollup')) => {
	await plugin.buildStart()
	return plugin
}
const watch = async (plugin: Adapter, id: string) => {
	const context = ctx()
	const code = await plugin.load.call(context, id)
	return { code, watched: context.addWatchFile.mock.calls.map(([file]) => file) }
}
beforeEach(() => {
	vi.resetAllMocks()
	vi.spyOn(fao, 'readFile').mockResolvedValue('body')
	mocks.config.mockReturnValue(succeed(cfg))
	mocks.contract.mockReturnValue('@tevm/contract')
	mocks.cache.mockImplementation(() => ({ files: new Map() }))
	mocks.compile.mockImplementation(async (_, id) => output(id))
	mocks.factory.mockImplementation((_config: unknown, _log: unknown, files: FileAccessObject) => ({
		resolveEsmModule: (id: string, dir: string, ast: boolean, bytecode: boolean) =>
			mocks.compile(files, id, dir, ast, bytecode),
	}))
})
afterEach(() => {
	vi.restoreAllMocks()
})

it('adapter creation stays independent of the workspace until buildStart', () => {
	adapter('vite')
	expect(mocks.config).not.toHaveBeenCalled()
	expect(mocks.cache).not.toHaveBeenCalled()
	expect(mocks.factory).not.toHaveBeenCalled()
})
it('a build initializes project resources but allocates resolvers lazily', async () => {
	await start()
	expect(mocks.config).toHaveBeenCalledExactlyOnceWith(root)
	expect(mocks.contract).toHaveBeenCalledExactlyOnceWith(root)
	expect(mocks.cache).toHaveBeenCalledExactlyOnceWith(cfg.cacheDir, fao, root)
	expect(mocks.factory).not.toHaveBeenCalled()
})
it('a config failure other than a missing file stops resource initialization', async () => {
	mocks.config.mockReturnValueOnce(fail({ _tag: 'InvalidConfig', message: 'bad setting' }))
	await expect(start()).rejects.toBeDefined()
	expect(mocks.cache).not.toHaveBeenCalled()
	expect(mocks.contract).not.toHaveBeenCalled()
})
it('an adapter can start again after a transient cache setup failure', async () => {
	const issue = new Error('cache unavailable')
	mocks.cache.mockImplementationOnce(() => {
		throw issue
	})
	const p = adapter('vite')
	await expect(p.buildStart()).rejects.toBe(issue)
	await p.buildStart()
	expect((await watch(p, a)).watched).toEqual([a])
})
it('an explicit bundled compiler version uses the local compiler without fetching another', async () => {
	const p = await start(adapter('vite', { solc: '0.8.39' }))
	await watch(p, a)
	expect(mocks.compiler).not.toHaveBeenCalled()
	expect(mocks.factory.mock.calls[0]?.[3]).toBe(solc)
})
it('a selected alternate compiler is shared by all loads in the build', async () => {
	const compiler = { version: 'fixture' }
	mocks.compiler.mockResolvedValue(compiler)
	const p = await start(adapter('rollup', { solc: '0.8.20' }))
	await Promise.all([watch(p, a), watch(p, b)])
	expect(mocks.compiler).toHaveBeenCalledTimes(1)
	expect(mocks.factory.mock.calls.map((call) => call[3])).toEqual([compiler, compiler])
})
it('an unavailable requested compiler fails the build before any source resolver exists', async () => {
	const issue = new Error('missing local version')
	mocks.compiler.mockRejectedValueOnce(issue)
	await expect(start(adapter('rollup', { solc: '0.8.20' }))).rejects.toBe(issue)
	expect(mocks.factory).not.toHaveBeenCalled()
})
it('the selected project contract entry is captured until the next build', async () => {
	mocks.contract.mockReturnValueOnce('tevm/contract')
	const p = await start()
	await watch(p, a)
	await watch(p, b)
	await p.buildStart()
	await watch(p, a)
	expect(mocks.factory.mock.calls.map((call) => call[5])).toEqual(['tevm/contract', 'tevm/contract', '@tevm/contract'])
})
it('a second build refreshes both configuration and the configured cache directory', async () => {
	const p = await start()
	await watch(p, a)
	const next = { cacheDir: join(root, 'next') }
	mocks.config.mockReturnValue(succeed(next))
	await p.buildStart()
	await watch(p, a)
	expect(mocks.cache.mock.calls.map((call) => call[0])).toEqual([cfg.cacheDir, next.cacheDir])
	expect(mocks.factory.mock.calls.map((call) => call[0])).toEqual([cfg, next])
})
it('loads share one cache but each has its own tracked file adapter', async () => {
	const p = await start()
	await Promise.all([watch(p, a), watch(p, b)])
	const [first, second] = mocks.factory.mock.calls
	expect(first![4]).toBe(second![4])
	expect(first![2]).not.toBe(second![2])
	expect(first![2]).not.toBe(fao)
	expect(mocks.cache).toHaveBeenCalledTimes(1)
})
it('unrelated plugin instances do not pool their caches', async () => {
	const left = await start()
	const right = await start()
	await watch(left, a)
	await watch(right, a)
	expect(mocks.factory.mock.calls[0]?.[4]).not.toBe(mocks.factory.mock.calls[1]?.[4])
})
it('the wrapper leaves synchronous and metadata accessors available to the bundler', async () => {
	await watch(await start(), a)
	const wrapped = mocks.compile.mock.calls[0]![0]
	expect(wrapped.stat).toBe(fao.stat)
	expect(wrapped.readFileSync).toBe(fao.readFileSync)
	expect(wrapped.writeFile).toBe(fao.writeFile)
	expect(wrapped.readFile).not.toBe(fao.readFile)
})
it('an ordinary source under a script-named directory remains ABI-only', async () => {
	const id = join(root, 'scripts.s.sol', 'Sample.sol')
	await watch(await start(), id)
	expect(mocks.compile).toHaveBeenCalledExactlyOnceWith(expect.anything(), id, root, false, false)
})
it('a script followed by an ordinary contract cannot leak the bytecode flag', async () => {
	const p = await start()
	await watch(p, script)
	await watch(p, a)
	expect(mocks.compile.mock.calls.map((call) => [call[1], call[4]])).toEqual([
		[script, true],
		[a, false],
	])
})
it('a test contract suffix does not opt in to script bytecode', async () => {
	await watch(await start(), 'Spec.t.sol')
	expect(mocks.compile.mock.calls[0]?.[4]).toBe(false)
})
it('resolver output is returned verbatim including Unicode, whitespace and source directives', async () => {
	const code = '// Résumé\r\nexport const label="☀"\n//# sourceMappingURL=Entry.js.map\n'
	mocks.compile.mockResolvedValue({ ...output(), code })
	expect(await watch(await start(), a)).toEqual({ code, watched: [] })
})
it('an empty emitted module is a successful string result', async () => {
	mocks.compile.mockResolvedValue({ ...output(a), code: '' })
	expect(await watch(await start(), a)).toEqual({ code: '', watched: [a] })
})
it('failed resolver creation preserves the thrown error without watching an unread entry', async () => {
	const issue = new Error('resolver creation failed')
	mocks.factory.mockImplementationOnce(() => {
		throw issue
	})
	const context = ctx()
	await expect((await start()).load.call(context, a)).rejects.toBe(issue)
	expect(context.addWatchFile).not.toHaveBeenCalled()
})
it('the watched read preserves both encoding and the returned file text', async () => {
	vi.mocked(fao.readFile).mockResolvedValue('encoded-source')
	mocks.compile.mockImplementation(async (files) => ({ ...output(), code: await files.readFile(a, 'latin1') }))
	expect(await watch(await start(), a)).toEqual({ code: 'encoded-source', watched: [a] })
	expect(fao.readFile).toHaveBeenCalledExactlyOnceWith(a, 'latin1')
})
it('a read registered before rejection stays watched for repair', async () => {
	const issue = new Error('missing source')
	vi.mocked(fao.readFile).mockRejectedValueOnce(issue)
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(b, 'utf8')
		return output()
	})
	const context = ctx()
	await expect((await start()).load.call(context, a)).rejects.toBe(issue)
	expect(context.addWatchFile).toHaveBeenCalledExactlyOnceWith(b)
})
it('a synchronous read failure also retains the attempted source', async () => {
	const issue = new Error('unavailable')
	vi.mocked(fao.readFile).mockImplementationOnce(() => {
		throw issue
	})
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(a, 'utf8')
		return output()
	})
	const context = ctx()
	await expect((await start()).load.call(context, a)).rejects.toBe(issue)
	expect(context.addWatchFile).toHaveBeenCalledExactlyOnceWith(a)
})
it('non-Solidity reads from config and cache files stay out of the graph', async () => {
	mocks.compile.mockImplementation(async (files) => {
		await Promise.all(['metadata.json', 'out.sol.d.ts', 'source.sol.map', a].map((id) => files.readFile(id, 'utf8')))
		return output()
	})
	expect((await watch(await start(), a)).watched).toEqual([a])
})
it('multiple reads of the same source trigger one watch but do not coalesce file access', async () => {
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(a, 'utf8')
		await files.readFile(a, 'utf8')
		return output()
	})
	expect((await watch(await start(), a)).watched).toEqual([a])
	expect(fao.readFile).toHaveBeenCalledTimes(2)
})
it('module IDs rather than import keys define the cached watch set', async () => {
	mocks.compile.mockResolvedValue({
		code: 'cached',
		modules: { '@alias/One.sol': { id: a }, '@alias/Two.sol': { id: b } },
	})
	expect((await watch(await start(), a)).watched).toEqual([a, b])
	expect(fao.readFile).not.toHaveBeenCalled()
})
it('distinct cached aliases for a single source collapse into one watch file', async () => {
	mocks.compile.mockResolvedValue(output(a, b, a))
	expect((await watch(await start(), a)).watched).toEqual([a, b])
})
it('observed sources precede cache-only dependencies, with no duplicate graph intersection', async () => {
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(b, 'utf8')
		return output(a, b, script)
	})
	expect((await watch(await start(), a)).watched).toEqual([b, a, script])
})
it('runtime dependencies are filtered when they appear only in reads', async () => {
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(join(root, 'node_modules', 'ui', a), 'utf8')
		return output(b)
	})
	expect((await watch(await start(), b)).watched).toEqual([b])
})
it('a Windows dependency segment is filtered in a mixed cached graph', async () => {
	mocks.compile.mockResolvedValue(output('C:\\pkg\\node_modules\\library\\Base.sol', 'C:\\pkg\\src\\Local.sol'))
	expect((await watch(await start(), a)).watched).toEqual(['C:\\pkg\\src\\Local.sol'])
})
it('a local directory whose name contains node_modules stays watched', async () => {
	const local = join(root, 'node_modules_examples', a)
	mocks.compile.mockResolvedValue(output(local))
	expect((await watch(await start(), a)).watched).toEqual([local])
})
it('watch registration happens after the resolver settles', async () => {
	const context = ctx()
	mocks.compile.mockImplementation(async (files) => {
		await files.readFile(a, 'utf8')
		expect(context.addWatchFile).not.toHaveBeenCalled()
		return output()
	})
	await (await start()).load.call(context, a)
	expect(context.addWatchFile).toHaveBeenCalledExactlyOnceWith(a)
})
it('a failed compilation does not leak its reads into the next load', async () => {
	const p = await start()
	mocks.compile.mockImplementationOnce(async (files) => {
		await files.readFile(b, 'utf8')
		throw new Error('parse failure')
	})
	await expect(watch(p, a)).rejects.toThrow('parse failure')
	expect((await watch(p, a)).watched).toEqual([a])
})
it('repeated loads of a changed graph replace the watch set rather than accumulating imports', async () => {
	const p = await start()
	mocks.compile.mockResolvedValueOnce(output(a, b)).mockResolvedValueOnce(output(a, script))
	expect((await watch(p, a)).watched).toEqual([a, b])
	expect((await watch(p, a)).watched).toEqual([a, script])
})
it('overlapping loads of the same entry keep their distinct observed dependencies', async () => {
	let release!: () => void
	const gate = new Promise<void>((done) => {
		release = done
	})
	let entered!: () => void
	const ready = new Promise<void>((done) => {
		entered = done
	})
	mocks.compile
		.mockImplementationOnce(async (files) => {
			await files.readFile(b, 'utf8')
			entered()
			await gate
			return output(a)
		})
		.mockResolvedValueOnce(output(a, script))
	const p = await start()
	const pending = watch(p, a)
	await ready
	try {
		expect((await watch(p, a)).watched).toEqual([a, script])
	} finally {
		release()
	}
	expect((await pending).watched).toEqual([b, a])
})
it('a shared import is registered in each parallel consumer context', async () => {
	mocks.compile.mockImplementation(async (files, id) => {
		await files.readFile('Shared.sol', 'utf8')
		return output(id)
	})
	const p = await start()
	const both = await Promise.all([watch(p, a), watch(p, b)])
	expect(both.map((r) => r.watched)).toEqual([
		['Shared.sol', a],
		['Shared.sol', b],
	])
})
it('a host error adding a watch surfaces as a load error', async () => {
	const issue = new Error('watcher closed')
	const context = ctx()
	context.addWatchFile.mockImplementation(() => {
		throw issue
	})
	await expect((await start()).load.call(context, a)).rejects.toBe(issue)
})
