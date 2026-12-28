import { join } from 'node:path'
import { fail, succeed } from 'effect/Effect'
import solc from 'solc'
import { beforeEach, expect, it, vi } from 'vitest'
import { bunFileAccesObject, bunPluginTevm } from './index.js'
import { type Compile, capture, compiled, install } from './testing-utils.hooks.js'

const stubs = vi.hoisted(() => ({
	config: vi.fn(),
	cache: vi.fn(),
	compiler: vi.fn(),
	factory: vi.fn(),
	compile: vi.fn<Compile>(),
}))
vi.mock('./bunFile.js', () => ({ file: () => ({ exists: async () => false }) }))
vi.mock('@tevm/config', () => ({ loadConfig: stubs.config, defaultConfig: { cacheDir: 'default-cache' } }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: stubs.cache }))
vi.mock('@tevm/solc', () => ({ createSolc: stubs.compiler }))
vi.mock('@tevm/base-bundler', () => ({ bundler: stubs.factory }))

const root = process.cwd()
const cfg = { cacheDir: 'build/tevm', remappings: { '@art/': 'lib/' } }
const id = join(root, 'Page.sol')
const plugin = () => bunPluginTevm({})
beforeEach(() => {
	vi.resetAllMocks()
	stubs.config.mockReturnValue(succeed(cfg))
	stubs.cache.mockImplementation(() => ({ entries: new Map() }))
	stubs.factory.mockImplementation(() => ({ resolveEsmModule: stubs.compile }))
	stubs.compile.mockImplementation(async (path) => compiled(path, path))
})
it('creating the plugin does not eagerly inspect a project or instantiate a compiler', () => {
	plugin()
	expect(stubs.config).not.toHaveBeenCalled()
	expect(stubs.compiler).not.toHaveBeenCalled()
	expect(stubs.factory).not.toHaveBeenCalled()
})
it('setup installs one resolver and one loader without compiling an entry', async () => {
	const hooks = await install(plugin())
	expect(hooks.loads).toHaveLength(1)
	expect(hooks.resolutions).toHaveLength(1)
	expect(stubs.compile).not.toHaveBeenCalled()
})
it('the loader accepts scripts and plain contracts without intercepting generated modules', async () => {
	const { filter } = (await install(plugin())).loads[0]!
	expect(
		['Page.sol', 'Page.s.sol', 'Page.sol.ts', 'Page.sol.js', 'Page.sol.d.ts', 'Page.sol?raw'].filter((p) =>
			filter.test(p),
		),
	).toEqual(['Page.sol', 'Page.s.sol'])
})
it('the runtime filter distinguishes standalone contract entry points from the umbrella package', async () => {
	const { filter } = (await install(plugin())).resolutions[0]!
	expect(
		[
			'tevm/contract',
			'@tevm/contract',
			'@tevm/contract/runtime/abi',
			'@tevm/contract-next-142',
			'other/@tevm/contract',
		].filter((p) => filter.test(p)),
	).toEqual(['@tevm/contract', '@tevm/contract/runtime/abi'])
})
it('configuration and cache use the same project root and the Bun file adapter', async () => {
	await install(plugin())
	expect(stubs.config).toHaveBeenCalledExactlyOnceWith(root)
	expect(stubs.cache).toHaveBeenCalledExactlyOnceWith(cfg.cacheDir, bunFileAccesObject, root)
})
it('a missing config actually runs the Effect fallback to the default cache directory', async () => {
	stubs.config.mockReturnValueOnce(fail({ _tag: 'FailedToReadConfigError' }))
	const hooks = await install(plugin())
	expect(stubs.cache).toHaveBeenCalledExactlyOnceWith('default-cache', bunFileAccesObject, root)
	expect((await hooks.load(id)).contents).toBe(id)
})
it('invalid configuration stops setup before cache allocation or hook publication', async () => {
	stubs.config.mockReturnValueOnce(fail({ _tag: 'InvalidConfig', message: 'bad remapping' }))
	const host = capture()
	await expect(plugin().setup(host.build)).rejects.toBeDefined()
	expect(stubs.cache).not.toHaveBeenCalled()
	expect(host.loads).toEqual([])
	expect(host.resolutions).toEqual([])
})
it('a cache setup error prevents alternate compiler acquisition', async () => {
	const issue = new Error('cache unavailable')
	stubs.cache.mockImplementationOnce(() => {
		throw issue
	})
	await expect(install(bunPluginTevm({ solc: '0.8.20' }))).rejects.toBe(issue)
	expect(stubs.compiler).not.toHaveBeenCalled()
	expect(stubs.factory).not.toHaveBeenCalled()
})
it('a rejected alternate compiler leaves the host without partial registration', async () => {
	const issue = new Error('compiler unavailable')
	stubs.compiler.mockRejectedValueOnce(issue)
	const host = capture()
	await expect(bunPluginTevm({ solc: '0.8.20' }).setup(host.build)).rejects.toBe(issue)
	expect(host.loads).toEqual([])
	expect(host.resolutions).toEqual([])
	expect(stubs.factory).not.toHaveBeenCalled()
})
it('a failed resolver factory can be retried with exactly one set of hooks', async () => {
	const issue = new Error('resolver offline')
	const host = capture()
	const instance = plugin()
	stubs.factory.mockImplementationOnce(() => {
		throw issue
	})
	await expect(instance.setup(host.build)).rejects.toBe(issue)
	await instance.setup(host.build)
	expect(host.loads).toHaveLength(1)
	expect(host.resolutions).toHaveLength(1)
	expect((await host.load(id)).watchFiles).toEqual([id])
})
it('setup waits for the selected compiler before publishing hooks', async () => {
	let finish!: (value: object) => void
	const compiler = new Promise<object>((done) => {
		finish = done
	})
	stubs.compiler.mockReturnValueOnce(compiler)
	const host = capture()
	const setup = bunPluginTevm({ solc: '0.8.20' }).setup(host.build)
	expect(host.loads).toEqual([])
	expect(host.resolutions).toEqual([])
	const selected = { name: 'fixture' }
	finish(selected)
	await setup
	expect(stubs.factory.mock.calls[0]?.[3]).toBe(selected)
	expect(host.loads).toHaveLength(1)
})
it('a compiler rejection does not preclude a successful retry on the same plugin instance', async () => {
	const instance = bunPluginTevm({ solc: '0.8.20' })
	const selected = { name: 'local-compiler' }
	stubs.compiler.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(selected)
	await expect(install(instance)).rejects.toThrow('offline')
	const host = await install(instance)
	expect(stubs.compiler).toHaveBeenCalledTimes(2)
	expect(stubs.factory.mock.calls[0]?.[3]).toBe(selected)
	expect((await host.load(id)).contents).toBe(id)
})
it('the default compiler instance is reused throughout one build', async () => {
	const host = await install(plugin())
	await Promise.all([host.load(id), host.load('Other.sol')])
	expect(stubs.factory).toHaveBeenCalledTimes(1)
	expect(stubs.factory.mock.calls[0]?.[3]).toBe(solc)
	expect(stubs.compiler).not.toHaveBeenCalled()
})
it('separate build hosts retain their own resolver closures after reusing the factory result', async () => {
	const instance = plugin()
	stubs.factory
		.mockReturnValueOnce({ resolveEsmModule: async () => compiled('first') })
		.mockReturnValueOnce({ resolveEsmModule: async () => compiled('second') })
	const a = await install(instance)
	const b = await install(instance)
	expect((await b.load(id)).contents).toBe('second')
	expect((await a.load(id)).contents).toBe('first')
	expect(stubs.factory.mock.calls[0]?.[4]).not.toBe(stubs.factory.mock.calls[1]?.[4])
})
it('a second setup sees new project settings without modifying the first config', async () => {
	const instance = plugin()
	const other = { cacheDir: 'out/second' }
	await install(instance)
	stubs.config.mockReturnValueOnce(succeed(other))
	await install(instance)
	expect(stubs.factory.mock.calls.map((args) => args[0])).toEqual([cfg, other])
	expect(stubs.cache.mock.calls.map((args) => args[0])).toEqual([cfg.cacheDir, other.cacheDir])
})
it('overlapping setups keep their selected compiler associated with their own cache', async () => {
	let resolve!: (v: object) => void
	stubs.compiler.mockReturnValueOnce(
		new Promise<object>((done) => {
			resolve = done
		}),
	)
	const pending = install(bunPluginTevm({ solc: '0.8.20' }))
	await install(plugin())
	const alternate = { name: 'other' }
	resolve(alternate)
	await pending
	expect(stubs.factory.mock.calls[0]?.[3]).toBe(solc)
	expect(stubs.factory.mock.calls[0]?.[4]).toBe(stubs.cache.mock.results[1]?.value)
	expect(stubs.factory.mock.calls[1]?.[3]).toBe(alternate)
	expect(stubs.factory.mock.calls[1]?.[4]).toBe(stubs.cache.mock.results[0]?.value)
})
it('an ordinary source is resolved against the project root with AST and bytecode disabled', async () => {
	await (await install(plugin())).load(id)
	expect(stubs.compile).toHaveBeenCalledExactlyOnceWith(id, root, false, false)
})
it('a script directory name does not opt every nested contract into bytecode', async () => {
	await (await install(plugin())).load(join(root, 'Tools.s.sol', 'Page.sol'))
	expect(stubs.compile.mock.calls[0]?.[3]).toBe(false)
})
it('a scripted load and a test source can share one resolver without leaking the bytecode flag', async () => {
	const host = await install(plugin())
	for (const file of ['Main.s.sol', 'Main.t.sol', 'Main.sol']) await host.load(file)
	expect(stubs.compile.mock.calls.map((args) => args.slice(2))).toEqual([
		[false, true],
		[false, false],
		[false, false],
	])
})
it('a nested dotted script path remains bytecode eligible', async () => {
	const file = join(root, 'docs v2', 'preview.blue.s.sol')
	await (await install(plugin())).load(file)
	expect(stubs.compile).toHaveBeenCalledExactlyOnceWith(file, root, false, true)
})
it('the compiler result is projected as exact code and watch paths with no forced loader', async () => {
	const code = '// café\r\nexport const page = 0;\n'
	const response = { ...compiled(code, id), asts: {}, solcOutput: {} }
	stubs.compile.mockResolvedValueOnce(response)
	expect(await (await install(plugin())).load(id)).toStrictEqual({ contents: code, watchFiles: [id] })
})
it('a compiler producing an empty module does not invent a watch entry', async () => {
	stubs.compile.mockResolvedValueOnce(compiled(''))
	expect(await (await install(plugin())).load(id)).toStrictEqual({ contents: '', watchFiles: [] })
})
it('watch paths come from resolved IDs and preserve graph order rather than alias spelling', async () => {
	stubs.compile.mockResolvedValueOnce({
		code: 'page',
		modules: { z: { id: 'Header.sol' }, x: { id: 'Base.sol' }, a: { id } },
	})
	expect((await (await install(plugin())).load(id)).watchFiles).toEqual(['Header.sol', 'Base.sol', id])
})
it('a cached dependency-only graph may produce a successful empty watch list', async () => {
	stubs.compile.mockResolvedValueOnce(
		compiled('cached', 'node_modules/kit/Widget.sol', 'pkg/node_modules/lib/Page.sol'),
	)
	expect(await (await install(plugin())).load(id)).toEqual({ contents: 'cached', watchFiles: [] })
})
it('dependency filtering works with Windows-style module identifiers', async () => {
	stubs.compile.mockResolvedValueOnce(compiled('cached', 'C:\\app\\node_modules\\ui\\Kit.sol', 'C:\\app\\Page.sol'))
	expect((await (await install(plugin())).load(id)).watchFiles).toEqual(['C:\\app\\Page.sol'])
})
it('consumers may edit their own watch arrays without changing a shared cache result', async () => {
	const shared = compiled('warm', id, 'Base.sol')
	stubs.compile.mockResolvedValue(shared)
	const host = await install(plugin())
	const first = await host.load(id)
	first.watchFiles.pop()
	expect((await host.load(id)).watchFiles).toEqual([id, 'Base.sol'])
	expect(Object.values(shared.modules)).toHaveLength(2)
})
it('a rebuild uses the current graph after a source removes an import', async () => {
	stubs.compile.mockResolvedValueOnce(compiled('v1', id, 'Base.sol')).mockResolvedValueOnce(compiled('v2', id))
	const host = await install(plugin())
	await host.load(id)
	expect(await host.load(id)).toEqual({ contents: 'v2', watchFiles: [id] })
})
it('a rejected compilation is retried without recreating the resolver', async () => {
	const issue = new Error('missing import')
	stubs.compile.mockRejectedValueOnce(issue)
	const host = await install(plugin())
	await expect(host.load(id)).rejects.toBe(issue)
	expect(await host.load(id)).toEqual({ contents: id, watchFiles: [id] })
	expect(stubs.factory).toHaveBeenCalledTimes(1)
})
it('parallel loads retain distinct outputs when the first compiler call completes last', async () => {
	let finish!: (out: ReturnType<typeof compiled>) => void
	const held = new Promise<ReturnType<typeof compiled>>((done) => {
		finish = done
	})
	stubs.compile.mockImplementation((path) => (path === id ? held : Promise.resolve(compiled('fast', 'Other.sol'))))
	const host = await install(plugin())
	const first = host.load(id)
	const second = await host.load('Other.sol')
	finish(compiled('slow', id))
	expect(second).toEqual({ contents: 'fast', watchFiles: ['Other.sol'] })
	expect(await first).toEqual({ contents: 'slow', watchFiles: [id] })
})
it('one failed request does not discard a successful sibling in the same build', async () => {
	stubs.compile.mockImplementation(async (path) => {
		if (path === id) throw new Error('missing')
		return compiled('ready', path)
	})
	const host = await install(plugin())
	const results = await Promise.allSettled([host.load(id), host.load('Other.sol')])
	expect(results).toMatchObject([
		{ status: 'rejected' },
		{ status: 'fulfilled', value: { contents: 'ready', watchFiles: ['Other.sol'] } },
	])
})
