import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { esbuildPluginTevm } from './index.js'

// Supply controlled upstream hooks, keeping the package adapter, createUnplugin and esbuild real.
const upstream = vi.hoisted(() => vi.fn())
vi.mock('@tevm/unplugin', async (importOriginal) => {
	const { createUnplugin } = await importOriginal<typeof import('@tevm/unplugin')>()
	return { createUnplugin, tevmUnplugin: upstream }
})

async function bundledExports(...plugins: Plugin[]) {
	const { metafile } = await build({
		entryPoints: [fileURLToPath(new URL('../test/Counter.sol', import.meta.url))],
		plugins,
		bundle: true,
		format: 'esm',
		loader: { '.sol': 'text' },
		metafile: true,
		write: false,
		logLevel: 'silent',
	})
	return Object.values(metafile.outputs).flatMap((output) => output.exports)
}

beforeEach(() => {
	upstream.mockReset()
})

// A single entry with no dependencies visits each enabled phase once, in this order.
const phases = ['buildStart', 'resolveId', 'load', 'buildEnd'] as const
const subsets = Array.from({ length: 2 ** phases.length }, (_, mask) => {
	const hooks = phases.filter((_, bit) => mask & (1 << bit))
	return { hooks, label: hooks.join(' + ') || 'no hooks' }
})

describe.each([
	{ mode: 'default', filter: undefined, accepts: true },
	{ mode: 'matching', filter: /Counter\.sol$/, accepts: true },
	{ mode: 'nonmatching', filter: /Broken\.sol$/, accepts: false },
])('adapter with $mode load filter', ({ filter, accepts }) => {
	it.each(subsets)('preserves hook order and module exports with $label', async ({ hooks }) => {
		const events: string[] = []
		const handlers = Object.fromEntries(
			hooks.map((hook) => [
				hook,
				() => {
					events.push(hook)
					return hook === 'load' ? 'export const Counter = 1' : undefined
				},
			]),
		)
		upstream.mockReturnValueOnce(
			Object.freeze({ name: '@tevm/rollup-plugin', esbuild: { onLoadFilter: filter }, ...handlers }),
		)
		const plugin = esbuildPluginTevm()
		const expected = hooks.filter((hook) => hook !== 'load' || accepts)
		expect(await bundledExports(plugin)).toEqual(expected.includes('load') ? ['Counter'] : ['default'])
		expect(events).toEqual(expected)
		expect(plugin.name).toBe('@tevm/esbuild-plugin')
		expect(upstream).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ framework: 'esbuild' }))
	})
})

it('keeps options and loaders separate when same-name plugins change order', async () => {
	const options = Object.freeze({})
	upstream
		.mockReturnValueOnce({ name: 'first', esbuild: { loader: 'ts' }, load: () => 'export const first: number = 1' })
		.mockReturnValueOnce({ name: 'second', load: () => 'export const second = 2' })
	const first = esbuildPluginTevm(options)
	const second = esbuildPluginTevm()

	expect([first.name, second.name]).toEqual(['@tevm/esbuild-plugin', '@tevm/esbuild-plugin'])
	expect(upstream).toHaveBeenCalledTimes(2)
	expect(upstream.mock.calls[0]?.[0]).toBe(options)
	expect(upstream.mock.calls[1]?.[0]).toBeUndefined()
	expect(await bundledExports(second, first)).toEqual(['second'])
	expect(await bundledExports(first, second)).toEqual(['first'])
})
