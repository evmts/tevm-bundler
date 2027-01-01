import { fail, succeed } from 'effect/Effect'
import { beforeEach, expect, it, vi } from 'vitest'
import { requirejsPluginTevm } from './requirejsPluginTevm.js'

const env = vi.hoisted(() => {
	const resolveCjsModule = vi.fn(async () => ({ code: 'exports.ok=true' }))
	return {
		loadConfig: vi.fn(),
		defaultConfig: { cacheDir: 'fallback' },
		createCache: vi.fn(),
		getContractPath: vi.fn(),
		createSolc: vi.fn(),
		local: { version: vi.fn(() => '0.8.39+commit.abc') },
		bundler: vi.fn(() => ({ resolveCjsModule })),
		resolveCjsModule,
		files: { exists: vi.fn(async () => false), readFile: vi.fn() },
	}
})
vi.mock('@tevm/config', () => ({ loadConfig: env.loadConfig, defaultConfig: env.defaultConfig }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: env.createCache }))
vi.mock('@tevm/base-bundler', () => ({ bundler: env.bundler, getContractPath: env.getContractPath }))
vi.mock('@tevm/solc', () => ({ createSolc: env.createSolc }))
vi.mock('solc', () => ({ default: env.local }))
vi.mock('./requirejsFileAccessObject.js', () => ({ requirejsFileAccessObject: env.files }))

const config = { cacheDir: 'build/cache', remappings: { '@lib/': 'vendor/' } }
const pinned = () => requirejsPluginTevm({ solc: '0.8.20' })
const load = async (plugin = requirejsPluginTevm()) => {
	const toUrl = vi.fn((name: string) => name)
	const fromText = vi.fn()
	const error = vi.fn()
	await plugin.load('Token.sol', { toUrl }, { fromText, error }, {})
	return { toUrl, fromText, error }
}
beforeEach(() => {
	vi.resetAllMocks()
	env.loadConfig.mockReturnValue(succeed(config))
	env.getContractPath.mockReturnValue('tevm/contract')
	env.createCache.mockImplementation(() => ({}))
	env.createSolc.mockResolvedValue({ version: 'other' })
})

it('normalization before first load starts no configuration or compiler work', () => {
	pinned().normalize('C.sol', (x) => x)
	expect(env.loadConfig).not.toHaveBeenCalled()
	expect(env.createSolc).not.toHaveBeenCalled()
})

it('discovers configuration relative to the process, even for a mapped resource', async () => {
	await load()
	expect(env.loadConfig).toHaveBeenCalledExactlyOnceWith(process.cwd())
})

it('connects the configured cache directory and project root to the Node adapter', async () => {
	await load()
	expect(env.createCache).toHaveBeenCalledExactlyOnceWith(config.cacheDir, env.files, process.cwd())
})

it('passes through the actual cache handle and complete config to the resolver', async () => {
	const cache = Object.freeze({ label: 'cache' })
	env.createCache.mockReturnValue(cache)
	await load()
	expect(env.bundler).toHaveBeenCalledExactlyOnceWith(config, console, env.files, env.local, cache, 'tevm/contract')
})

it('detects the runtime package once for the project even across repeated loads', async () => {
	const plugin = requirejsPluginTevm()
	await load(plugin)
	await load(plugin)
	expect(env.getContractPath).toHaveBeenCalledExactlyOnceWith(process.cwd())
})

it('falls back to the default cache and resolver configuration on a missing file', async () => {
	env.loadConfig.mockReturnValue(fail({ _tag: 'FailedToReadConfigError' }))
	const result = await load()
	expect(result.error).not.toHaveBeenCalled()
	expect(env.createCache).toHaveBeenCalledWith('fallback', env.files, process.cwd())
	expect(env.bundler).toHaveBeenCalledWith(
		env.defaultConfig,
		console,
		env.files,
		env.local,
		expect.anything(),
		'tevm/contract',
	)
})

it('does not silently use defaults for unrelated configuration failures', async () => {
	env.loadConfig.mockReturnValue(fail({ _tag: 'InvalidConfigError', message: 'wrong type' }))
	const result = await load()
	expect(result.error).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
	expect(env.createCache).not.toHaveBeenCalled()
	expect(result.toUrl).not.toHaveBeenCalled()
})

it('recovers from a synchronous configuration exception without rebuilding the plugin', async () => {
	const plugin = pinned()
	const error = new Error('config temporarily unavailable')
	env.loadConfig.mockImplementationOnce(() => {
		throw error
	})
	expect((await load(plugin)).error.mock.calls[0]?.[0]).toBe(error)
	expect((await load(plugin)).fromText).toHaveBeenCalledOnce()
	expect(env.loadConfig).toHaveBeenCalledTimes(2)
})

it('cache setup failure never starts a compiler download or URL lookup', async () => {
	env.createCache.mockImplementationOnce(() => {
		throw new Error('no cache')
	})
	const result = await load(pinned())
	expect(result.error).toHaveBeenCalledExactlyOnceWith(new Error('no cache'))
	expect(env.createSolc).not.toHaveBeenCalled()
	expect(result.toUrl).not.toHaveBeenCalled()
})

it('reloads updated configuration when retrying failed cache creation', async () => {
	const plugin = pinned()
	env.createCache.mockImplementationOnce(() => {
		throw new Error('no cache')
	})
	await load(plugin)
	env.loadConfig.mockReturnValue(succeed({ cacheDir: 'updated' }))
	expect((await load(plugin)).fromText).toHaveBeenCalledOnce()
	expect(env.createCache).toHaveBeenLastCalledWith('updated', env.files, process.cwd())
})

it('contract discovery failure is delivered before selecting a compiler', async () => {
	const error = new Error('runtime missing')
	env.getContractPath.mockImplementationOnce(() => {
		throw error
	})
	const result = await load(pinned())
	expect(result.error.mock.calls[0]?.[0]).toBe(error)
	expect(env.createSolc).not.toHaveBeenCalled()
	expect(env.bundler).not.toHaveBeenCalled()
})

it('a recovered runtime package is detected anew on retry', async () => {
	const plugin = requirejsPluginTevm()
	env.getContractPath
		.mockImplementationOnce(() => {
			throw new Error('missing')
		})
		.mockReturnValue('@tevm/contract')
	await load(plugin)
	await load(plugin)
	expect(env.bundler).toHaveBeenCalledExactlyOnceWith(
		config,
		console,
		env.files,
		env.local,
		expect.anything(),
		'@tevm/contract',
	)
})

it('uses the default compiler without requiring a version query', async () => {
	env.local.version.mockImplementationOnce(() => {
		throw new Error('unused')
	})
	expect((await load()).fromText).toHaveBeenCalledOnce()
	expect(env.local.version).not.toHaveBeenCalled()
})

it('honors the exact remote compiler object returned for a different release', async () => {
	const compiler = { label: '0.8.20' }
	env.createSolc.mockResolvedValue(compiler)
	await load(pinned())
	expect(env.bundler).toHaveBeenCalledWith(config, console, env.files, compiler, expect.anything(), 'tevm/contract')
})

it('retries version detection after a bundled compiler exception', async () => {
	env.local.version.mockImplementationOnce(() => {
		throw new Error('version unavailable')
	})
	const plugin = pinned()
	expect((await load(plugin)).error).toHaveBeenCalledOnce()
	expect((await load(plugin)).fromText).toHaveBeenCalledOnce()
	expect(env.local.version).toHaveBeenCalledTimes(2)
})

it('does not compare compiler versions by a shared string prefix', async () => {
	env.local.version.mockReturnValue('0.8.200+commit.abc')
	await load(pinned())
	expect(env.createSolc).toHaveBeenCalledExactlyOnceWith('0.8.20')
})

it('selects the requested release even if the original options object changes', async () => {
	const options: { solc: '0.8.20' | '0.8.21' } = { solc: '0.8.20' }
	const plugin = requirejsPluginTevm(options)
	options.solc = '0.8.21'
	await load(plugin)
	expect(env.createSolc).toHaveBeenCalledExactlyOnceWith('0.8.20')
})

it('defers all resource lookups until the pending compiler becomes available', async () => {
	const pending = Promise.withResolvers<object>()
	env.createSolc.mockReturnValue(pending.promise)
	const toUrl = vi.fn((x: string) => x)
	const task = pinned().load('Token.sol', { toUrl }, { fromText: vi.fn(), error: vi.fn() }, null)
	await Promise.resolve()
	expect(toUrl).not.toHaveBeenCalled()
	expect(env.files.exists).not.toHaveBeenCalled()
	pending.resolve({})
	await task
	expect(toUrl).toHaveBeenCalledOnce()
})

it('an independent local loader completes while a pinned compiler is pending', async () => {
	const pending = Promise.withResolvers<object>()
	env.createSolc.mockReturnValue(pending.promise)
	const delayed = load(pinned())
	expect((await load()).fromText).toHaveBeenCalledOnce()
	expect(env.bundler).toHaveBeenCalledOnce()
	pending.resolve({})
	expect((await delayed).fromText).toHaveBeenCalledOnce()
})

it('two loaders with the same pin have independent cache and compiler lifetimes', async () => {
	const a = pinned(),
		b = pinned()
	await Promise.all([load(a), load(b), load(a)])
	expect(env.createSolc).toHaveBeenCalledTimes(2)
	expect(env.createCache).toHaveBeenCalledTimes(2)
	expect(env.createCache.mock.results[0]?.value).not.toBe(env.createCache.mock.results[1]?.value)
})

it('uses a fresh cache when a compiler failure forces reinitialization', async () => {
	const plugin = pinned()
	env.createSolc.mockRejectedValueOnce('unavailable')
	expect((await load(plugin)).error).toHaveBeenCalledExactlyOnceWith(new Error('unavailable'))
	await load(plugin)
	expect(env.createCache).toHaveBeenCalledTimes(2)
	expect(env.bundler).toHaveBeenCalledWith(
		config,
		console,
		env.files,
		expect.anything(),
		env.createCache.mock.results[1]?.value,
		'tevm/contract',
	)
})

it('a bundler constructor failure is shared by simultaneous callers', async () => {
	const error = new Error('cannot construct')
	env.bundler.mockImplementationOnce(() => {
		throw error
	})
	const plugin = requirejsPluginTevm()
	const results = await Promise.all([load(plugin), load(plugin)])
	expect(env.bundler).toHaveBeenCalledOnce()
	for (const result of results) {
		expect(result.error.mock.calls[0]?.[0]).toBe(error)
		expect(result.toUrl).not.toHaveBeenCalled()
	}
})

it('multiple failed resolver constructions do not poison the first successful one', async () => {
	const plugin = pinned()
	const stop = (): never => {
		throw new Error('pending')
	}
	env.bundler.mockImplementationOnce(stop).mockImplementationOnce(stop)
	for (let i = 0; i < 2; i++) expect((await load(plugin)).error).toHaveBeenCalledOnce()
	for (let i = 0; i < 2; i++) expect((await load(plugin)).fromText).toHaveBeenCalledOnce()
	expect(env.bundler).toHaveBeenCalledTimes(3)
})

it('an error callback can immediately retry initialization', async () => {
	const plugin = pinned()
	env.createSolc.mockRejectedValueOnce(new Error('retry'))
	let retry: ReturnType<typeof load> | undefined
	await plugin.load(
		'Token.sol',
		{ toUrl: (x) => x },
		{
			fromText: vi.fn(),
			error: () => {
				retry = load(plugin)
			},
		},
		{},
	)
	expect((await retry)?.fromText).toHaveBeenCalledOnce()
	expect(env.createSolc).toHaveBeenCalledTimes(2)
})

// Two subscribers independently decide whether to retry inside their error handler
// and whether to throw afterwards. A third request arrives after both handlers run.
const policies = [
	{ retry: false, throws: false },
	{ retry: false, throws: true },
	{ retry: true, throws: false },
	{ retry: true, throws: true },
]
const retryCases = policies.flatMap((left) =>
	policies.flatMap((right) => [false, true].map((failAgain) => ({ left, right, failAgain }))),
)

it.each(retryCases)(
	'isolates handlers $left and $right while sharing initialization (retry fails = $failAgain)',
	async ({ left, right, failAgain }) => {
		const plugin = pinned()
		const initialError = new Error('first attempt')
		const second = Promise.withResolvers<object>()
		env.createSolc.mockRejectedValueOnce(initialError).mockReturnValueOnce(second.promise)
		const retries: ReturnType<typeof load>[] = []
		const toUrl = vi.fn((name: string) => name)

		const subscribers = [left, right].map(async ({ retry, throws }, index) => {
			const handlerError = new Error(`handler ${index}`)
			const fromText = vi.fn()
			const error = vi.fn((_error: Error) => {
				if (retry) retries.push(load(plugin))
				if (throws) throw handlerError
			})
			const task = plugin.load('Token.sol', { toUrl }, { fromText, error }, {})
			if (throws) await expect(task).rejects.toBe(handlerError)
			else await expect(task).resolves.toBeUndefined()
			expect(error).toHaveBeenCalledOnce()
			expect(error.mock.calls[0]?.[0]).toBe(initialError)
			expect(fromText).not.toHaveBeenCalled()
		})
		await Promise.all(subscribers)
		expect(toUrl).not.toHaveBeenCalled()
		const attemptsBeforeJoin = env.createSolc.mock.calls.length

		// Even the last subscriber of the failed attempt must leave any new pending resolver intact.
		retries.push(load(plugin))
		const retryError = new Error('second attempt')
		if (failAgain) second.reject(retryError)
		else second.resolve({})
		const results = await Promise.all(retries)
		const immediateRetries = Number(left.retry) + Number(right.retry)
		expect(attemptsBeforeJoin).toBe(immediateRetries ? 2 : 1)
		expect(env.createSolc).toHaveBeenCalledTimes(2)
		for (const result of results) {
			if (failAgain) {
				expect(result.error).toHaveBeenCalledOnce()
				expect(result.error.mock.calls[0]?.[0]).toBe(retryError)
				expect(result.toUrl).not.toHaveBeenCalled()
				expect(result.fromText).not.toHaveBeenCalled()
			} else {
				expect(result.error).not.toHaveBeenCalled()
				expect(result.fromText).toHaveBeenCalledOnce()
			}
		}

		// Successful initialization is shared, but each successful request still compiles once.
		const final = await load(plugin)
		expect(final.error).not.toHaveBeenCalled()
		expect(final.fromText).toHaveBeenCalledOnce()
		expect(env.createSolc).toHaveBeenCalledTimes(failAgain ? 3 : 2)
		expect(env.bundler).toHaveBeenCalledOnce()
		expect(env.resolveCjsModule).toHaveBeenCalledTimes(failAgain ? 1 : immediateRetries + 2)
	},
)

it('a compile-time failure leaves successful initialization intact', async () => {
	const plugin = pinned()
	env.resolveCjsModule.mockRejectedValueOnce(new Error('syntax'))
	expect((await load(plugin)).error).toHaveBeenCalledOnce()
	expect((await load(plugin)).fromText).toHaveBeenCalledOnce()
	expect(env.createSolc).toHaveBeenCalledOnce()
	expect(env.loadConfig).toHaveBeenCalledOnce()
	expect(env.bundler).toHaveBeenCalledOnce()
})
