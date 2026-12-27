import defaultSolc from 'solc'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requirejsPluginTevm } from './requirejsPluginTevm.js'

const { bundler, createSolc, exists, readFile, resolveCjsModule } = vi.hoisted(() => {
	const resolveCjsModule = vi.fn().mockResolvedValue({ code: 'module.exports = { Counter: {} }' })
	return {
		bundler: vi.fn(() => ({ resolveCjsModule })),
		createSolc: vi.fn(),
		exists: vi.fn(),
		readFile: vi.fn(),
		resolveCjsModule,
	}
})
vi.mock('@tevm/base-bundler', () => ({ bundler, getContractPath: () => '@tevm/contract' }))
vi.mock('@tevm/solc', () => ({ createSolc }))
vi.mock('./requirejsFileAccessObject.js', () => ({ requirejsFileAccessObject: { exists, readFile } }))

const req = { toUrl: (name: string) => `/contracts/${name}` }
const onload = () => ({ fromText: vi.fn(), error: vi.fn() })

describe('requirejsPluginTevm', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		exists.mockResolvedValue(false)
	})

	it('delegates path normalization to RequireJS', () => {
		expect(requirejsPluginTevm().normalize('test.sol', (path: string) => `/normalized/${path}`)).toBe(
			'/normalized/test.sol',
		)
	})

	it.each([{}, { solc: defaultSolc.version().split('+')[0] }])(
		'reuses the installed compiler for %o',
		async (options) => {
			const plugin = requirejsPluginTevm(options)
			expect(bundler).not.toHaveBeenCalled()
			const loaded = onload()
			await plugin.load('Counter.sol', req, loaded, {})
			expect(loaded.error).not.toHaveBeenCalled()
			expect(createSolc).not.toHaveBeenCalled()
			expect(bundler).toHaveBeenCalledWith(
				expect.anything(),
				console,
				expect.anything(),
				defaultSolc,
				expect.anything(),
				'@tevm/contract',
			)
			expect(loaded.fromText).toHaveBeenCalledWith(expect.stringContaining("define(['@tevm/contract']"))
			expect(loaded.fromText).toHaveBeenCalledWith(expect.stringContaining('module.exports = { Counter: {} }'))
		},
	)

	it('shares one pending compiler and resolver across concurrent loads, then reuses them', async () => {
		const compiler = Promise.withResolvers<typeof defaultSolc>()
		createSolc.mockReturnValue(compiler.promise)
		const plugin = requirejsPluginTevm({ solc: '0.8.20' })
		const loaded = onload()
		const first = plugin.load('Counter.sol', req, loaded, {})
		const second = plugin.load('Script.s.sol', req, loaded, {})
		compiler.resolve(defaultSolc)
		await Promise.all([first, second])
		await plugin.load('Third.sol', req, loaded, {})
		expect(loaded.error).not.toHaveBeenCalled()
		expect(createSolc).toHaveBeenCalledExactlyOnceWith('0.8.20')
		expect(bundler).toHaveBeenCalledTimes(1)
		expect(resolveCjsModule).toHaveBeenCalledWith('/contracts/Counter.sol', process.cwd(), false, false)
		expect(resolveCjsModule).toHaveBeenCalledWith('/contracts/Script.s.sol', process.cwd(), false, true)
		expect(loaded.fromText).toHaveBeenCalledTimes(3)
	})

	it('reports a failed initialization to each caller and retries on the next request', async () => {
		const compiler = Promise.withResolvers<typeof defaultSolc>()
		createSolc.mockReturnValue(compiler.promise)
		const plugin = requirejsPluginTevm({ solc: '0.8.20' })
		const first = onload()
		const second = onload()
		const pending = [plugin.load('First.sol', req, first, {}), plugin.load('Second.sol', req, second, {})]
		const error = new Error('compiler unavailable')
		compiler.reject(error)
		await Promise.all(pending)
		for (const callback of [first, second]) {
			expect(callback.error).toHaveBeenCalledExactlyOnceWith(error)
			expect(callback.fromText).not.toHaveBeenCalled()
		}
		createSolc.mockResolvedValue(defaultSolc)
		const retry = onload()
		await plugin.load('First.sol', req, retry, {})
		expect(retry.fromText).toHaveBeenCalledOnce()
		expect(retry.error).not.toHaveBeenCalled()
		expect(createSolc).toHaveBeenCalledTimes(2)
		expect(bundler).toHaveBeenCalledOnce()
	})

	it('passes the first runtime sidecar to RequireJS without compiling it', async () => {
		exists.mockImplementation(async (path: string) => path.endsWith('.js') || path.endsWith('.mjs'))
		const sidecar = 'define([], () => ({ Counter: {} }))'
		readFile.mockResolvedValue(sidecar)
		const loaded = onload()
		await requirejsPluginTevm().load('Counter.sol', req, loaded, {})
		expect(readFile).toHaveBeenCalledExactlyOnceWith('/contracts/Counter.sol.js', 'utf8')
		expect(loaded.fromText).toHaveBeenCalledExactlyOnceWith(sidecar)
		expect(resolveCjsModule).not.toHaveBeenCalled()
	})

	it('reports non-Error compilation failures to RequireJS', async () => {
		resolveCjsModule.mockRejectedValueOnce('invalid input')
		const loaded = onload()
		await requirejsPluginTevm().load('Bad.sol', req, loaded, {})
		expect(loaded.error).toHaveBeenCalledExactlyOnceWith(new Error('invalid input'))
		expect(loaded.fromText).not.toHaveBeenCalled()
	})
})
