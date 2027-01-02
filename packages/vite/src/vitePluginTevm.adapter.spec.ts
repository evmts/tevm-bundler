import { resolveConfig } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { vitePluginTevm } from './index.js'

type Args = Parameters<typeof vitePluginTevm>

// Observe the compiler factory boundary while keeping the real Unplugin adapters.
const factory = vi.hoisted(() =>
	vi.fn((options: Args[0], meta: { framework: string }) => ({
		name: `tevm-probe-${meta.framework}`,
		vite: {
			api: { options },
			config: () => ({ define: { __SOLC__: JSON.stringify(options?.solc ?? 'bundled') } }),
		},
	})),
)

vi.mock('@tevm/unplugin', async (importOriginal) => {
	const { createUnplugin } = await importOriginal<typeof import('@tevm/unplugin')>()
	return { createUnplugin, tevmUnplugin: factory }
})

describe('vitePluginTevm adapter', () => {
	it('forwards each call independently, including after a pinned compiler', () => {
		const inputs: Args[] = [
			[],
			[undefined],
			[Object.freeze({})],
			[Object.freeze({ solc: '0.8.38' })],
			[Object.freeze({ solc: '0.8.39' })],
		]

		// All 5³ call histories, including repeats and switching back to an earlier choice.
		for (const first of inputs) {
			for (const second of inputs) {
				for (const third of inputs) {
					factory.mockClear()
					const trace = [first, second, third]
					const expected = trace.map(([options]) => [options, 'vite'])
					const plugins = trace.map((args) => vitePluginTevm(...args))
					const received = factory.mock.calls.map(([options, meta]) => [options, meta.framework])
					expect(received).toStrictEqual(expected)
					expect(plugins.map((plugin) => plugin.api)).toStrictEqual(trace.map(([options]) => ({ options })))
					expect(new Set(plugins).size).toBe(trace.length)
				}
			}
		}
	})

	it('propagates a factory failure without retrying with the bundled compiler', () => {
		const failure = new Error('compiler unavailable')
		factory.mockClear()
		factory.mockImplementationOnce(() => {
			throw failure
		})
		expect(() => vitePluginTevm({ solc: '0.8.38' })).toThrow(failure)
		expect(factory).toHaveBeenCalledTimes(1)
		expect(vitePluginTevm().name).toBe('tevm-probe-vite')
	})

	it('exposes the Vite config hook for each instance even when resolved out of order', async () => {
		const pinned = vitePluginTevm({ solc: '0.8.39' })
		const bundled = vitePluginTevm()
		const serve = await resolveConfig({ configFile: false, envDir: false, plugins: [bundled] }, 'serve')
		const build = await resolveConfig({ configFile: false, envDir: false, plugins: [pinned] }, 'build')
		expect(serve.define?.['__SOLC__']).toBe('"bundled"')
		expect(build.define?.['__SOLC__']).toBe('"0.8.39"')
	})
})
