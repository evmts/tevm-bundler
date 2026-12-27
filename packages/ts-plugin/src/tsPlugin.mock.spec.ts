import path from 'node:path'
import { defaultConfig } from '@tevm/config'
import type typescript from 'typescript/lib/tsserverlibrary.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefinitionServiceDecorator } from './decorators/getDefinitionAtPosition.js'
import { tsPlugin } from './tsPlugin.js'

vi.mock('@tevm/bundler-cache', () => ({
	createCache: vi.fn(() => ({})),
}))

vi.mock('./decorators/getDefinitionAtPosition.js', () => ({
	getDefinitionServiceDecorator: vi.fn((service) => service),
}))

vi.mock('./decorators/index.js', () => ({
	getScriptKindDecorator: vi.fn(),
	getScriptSnapshotDecorator: vi.fn(() => vi.fn()),
	resolveModuleNameLiteralsDecorator: vi.fn(),
}))

const createPlugin = (fixture: string, info: (message: string) => void) => {
	const ts: Partial<typeof typescript> = { createLanguageService: vi.fn() }
	const plugin = tsPlugin({ typescript: ts as typeof typescript })
	plugin.create({
		languageServiceHost: {},
		project: {
			getCurrentDirectory: () => path.join(__dirname, 'fixtures', fixture),
			projectService: { logger: { info } },
		},
	} as typescript.server.PluginCreateInfo)
}

describe('tsPlugin configuration', () => {
	afterEach(() => {
		vi.restoreAllMocks()
		vi.clearAllMocks()
	})

	it('uses defaults and warns once through tsserver without printing the underlying errors', () => {
		const info = vi.fn()
		const output = vi.spyOn(console, 'log').mockImplementation(() => {})
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

		createPlugin('missing', info)

		expect(vi.mocked(getDefinitionServiceDecorator).mock.calls[0]?.[1]).toBe(defaultConfig)
		expect(info).toHaveBeenCalledExactlyOnceWith(
			'[tevm-ts-plugin] warning: Unable to read Tevm configuration. Using defaults.',
		)
		expect(output).not.toHaveBeenCalled()
		expect(errors).not.toHaveBeenCalled()
	})

	it('applies project options without a fallback warning', () => {
		const info = vi.fn()
		createPlugin('basic', info)

		expect(vi.mocked(getDefinitionServiceDecorator).mock.calls[0]?.[1].libs).toContain('mylib')
		expect(info).not.toHaveBeenCalled()
	})

	it('propagates invalid configuration instead of using defaults', () => {
		const info = vi.fn()
		expect(() => createPlugin('invalidJson', info)).toThrow('Invalid tsconfig.json detected')
		expect(info).not.toHaveBeenCalled()
		expect(getDefinitionServiceDecorator).not.toHaveBeenCalled()
	})
})
