import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'
import { describe, expect, it, vi } from 'vitest'
import { rspackPluginTevm } from './rspackPluginTevm.js'

const factory = vi.hoisted(() => vi.fn(() => ({ apply: vi.fn() })))
vi.mock('@tevm/unplugin', () => ({
	createUnplugin: vi.fn(() => ({ rspack: factory })),
	tevmUnplugin: vi.fn(),
}))

describe('rspackPluginTevm', () => {
	it('selects the Rspack factory from the Tevm adapter', () => {
		expect(createUnplugin).toHaveBeenCalledExactlyOnceWith(tevmUnplugin)
		expect(rspackPluginTevm).toBe(factory)
	})

	it('forwards the selected compiler to the factory', () => {
		const options = { solc: '0.8.20' } as const
		const plugin = rspackPluginTevm(options)
		expect(factory).toHaveBeenCalledExactlyOnceWith(options)
		expect(plugin).toBe(factory.mock.results[0]?.value)
	})
})
