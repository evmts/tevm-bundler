import type { SolcVersions } from '@tevm/solc'
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { WebpackPluginInstance } from 'webpack'

const mocks = vi.hoisted(() => ({
	webpack: vi.fn((options) => ({
		name: '@tevm/webpack-plugin',
		options,
		apply: vi.fn(),
	})),
}))

vi.mock('./unplugin.js', () => ({
	unplugin: { webpack: mocks.webpack },
}))

import { type WebpackPluginConstructor, WebpackPluginTevm } from './index.js'

it('exposes Webpack types with an optional compiler release', () => {
	expectTypeOf(WebpackPluginTevm).toEqualTypeOf<WebpackPluginConstructor>()
	expectTypeOf<ConstructorParameters<typeof WebpackPluginTevm>[0]>().toEqualTypeOf<
		{ solc?: SolcVersions } | undefined
	>()
	expectTypeOf<InstanceType<typeof WebpackPluginTevm>>().toEqualTypeOf<WebpackPluginInstance>()
})

describe('WebpackPluginTevm', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('creates and returns the webpack adapter with the provided options', () => {
		const options = { solc: '0.8.30' as const }
		const plugin = new WebpackPluginTevm(options)

		expect(mocks.webpack).toHaveBeenCalledOnce()
		expect(mocks.webpack).toHaveBeenCalledWith(options)
		expect(plugin).toMatchObject({
			name: '@tevm/webpack-plugin',
			options,
		})
		expect(plugin.apply).toBeTypeOf('function')
	})

	it('returns the webpack adapter when constructed without options', () => {
		const plugin = new WebpackPluginTevm()

		expect(mocks.webpack).toHaveBeenCalledOnce()
		expect(mocks.webpack).toHaveBeenCalledWith(undefined)
		expect(plugin.apply).toBeTypeOf('function')
		expect(plugin).toBe(mocks.webpack.mock.results[0]?.value)
	})
})
