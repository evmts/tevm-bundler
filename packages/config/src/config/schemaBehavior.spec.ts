import { flip, runSync } from 'effect/Effect'
import { describe, expect, it, vi } from 'vitest'
import type { CompilerConfig } from '../types.js'
import { ConfigFnThrowError, InvalidConfigError, validateUserConfig } from './validateUserConfig.js'

const invalid = (value: unknown) => runSync(flip(validateUserConfig(() => value as CompilerConfig)))

describe('configuration shape errors', () => {
	it('does not coerce a textual debug flag', () => {
		expect(invalid({ debug: 'false' }).message).toContain('debug')
	})

	it('rejects an array of cache locations instead of picking one', () => {
		expect(invalid({ cacheDir: ['out', 'build'] }).message).toContain('cacheDir')
	})

	it('identifies an invalid element in a library list', () => {
		const error = invalid({ libs: ['valid', 42] })
		expect(error.message).toContain('libs')
		expect(error.message).toContain('[1]')
	})

	it('does not coerce a boolean into an ABI glob', () => {
		expect(invalid({ jsonAsConst: true }).message).toContain('jsonAsConst')
	})

	it('rejects a pattern array with a nested list', () => {
		expect(invalid({ jsonAsConst: ['ok', ['nested']] }).message).toContain('jsonAsConst')
	})

	it('names the remapping whose target is not a string', () => {
		const error = invalid({ remappings: { 'good/': 'src/', 'broken/': ['lib/'] } })
		expect(error.message).toContain('broken/')
	})

	it('rejects a null optional property instead of treating it as absent', () => {
		expect(invalid({ debug: null })._tag).toBe('InvalidConfigError')
	})

	it('requires the exact plugin literal when a name is provided', () => {
		expect(invalid({ name: 'other' }).message).toContain('@tevm/ts-plugin')
	})

	it('reports independent field errors in a single validation pass', () => {
		const error = invalid({ cacheDir: false, debug: 0, libs: 1 })
		for (const key of ['cacheDir', 'debug', 'libs']) expect(error.message).toContain(key)
	})

	it('preserves the structured parse failure for callers', () => {
		const error = invalid({ cacheDir: 42 })
		expect(error).toBeInstanceOf(InvalidConfigError)
		expect(error.cause).toMatchObject({ _tag: 'ParseError' })
	})

	it('reports misspelled options even beside valid fields', () => {
		expect(invalid({ debug: true, cacheDirectory: 'build' }).message).toContain('cacheDirectory')
	})

	it('still validates recognized fields in permissive plugin mode', () => {
		const value = { debug: 'yes', editorSetting: true }
		const error = runSync(flip(validateUserConfig(() => value as unknown as CompilerConfig, 'ignore')))
		expect(error).toBeInstanceOf(InvalidConfigError)
		expect(error.message).toContain('debug')
		expect(error.message).not.toContain('editorSetting')
	})
})

describe('factory decoding', () => {
	it('runs the factory only when the effect is evaluated', () => {
		const factory = vi.fn(() => ({ debug: true }))
		const task = validateUserConfig(factory)
		expect(factory).not.toHaveBeenCalled()
		expect(runSync(task)).toEqual({ debug: true })
		expect(factory).toHaveBeenCalledOnce()
	})

	it('reads changed inputs when rerunning the same effect', () => {
		let cacheDir = 'first'
		const task = validateUserConfig(() => ({ cacheDir }))
		expect(runSync(task).cacheDir).toBe('first')
		cacheDir = 'second'
		expect(runSync(task).cacheDir).toBe('second')
	})

	it('allows a retry after a thrown factory error', () => {
		let ready = false
		const effect = validateUserConfig(() => {
			if (!ready) throw new Error('not ready')
			return { libs: ['generated'] }
		})
		expect(runSync(flip(effect))).toBeInstanceOf(ConfigFnThrowError)
		ready = true
		expect(runSync(effect)).toEqual({ libs: ['generated'] })
	})

	it('keeps the original thrown object as the error cause', () => {
		const cause = { source: 'workspace', line: 5 }
		const error = runSync(
			flip(
				validateUserConfig(() => {
					throw cause
				}),
			),
		)
		expect(error.cause).toBe(cause)
	})

	it('does not supply defaults during validation', () => {
		expect(runSync(validateUserConfig(() => ({ debug: false })))).toStrictEqual({ debug: false })
	})

	it('keeps the scalar JSON pattern form until normalization', () => {
		const config = { jsonAsConst: '**/*.abi.json' }
		expect(runSync(validateUserConfig(() => config))).toStrictEqual(config)
	})

	it('copies the remapping table instead of sharing the factory object', () => {
		const remappings = { 'foo/': 'old/' }
		const config = runSync(validateUserConfig(() => ({ remappings })))
		remappings['foo/'] = 'changed/'
		expect(config.remappings).toEqual({ 'foo/': 'old/' })
	})

	it('leaves a frozen plugin object intact while filtering editor fields', () => {
		const plugin = Object.freeze({ debug: false, editorOnly: true })
		expect(runSync(validateUserConfig(() => plugin, 'ignore'))).toStrictEqual({ debug: false })
		expect(plugin.editorOnly).toBe(true)
	})
})
