import { flip, runSync } from 'effect/Effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DefineConfigError, defineConfig } from '../defineConfig.js'
import type { CompilerConfig } from '../types.js'
import { loadFoundryConfig } from './loadFoundryConfig.js'

const forge = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync: forge }))
const root = '/workspace/project'
const reply = (config: unknown) => forge.mockReturnValue(Buffer.from(JSON.stringify(config)))
const program = (options: CompilerConfig) => defineConfig(() => options).configFn(root)
const resolve = (options: CompilerConfig) => runSync(program(options))
beforeEach(() => {
	forge.mockReset()
	reply({})
})

describe('offline Foundry response projection', () => {
	it('skips the executable for an explicitly disabled project', () => {
		resolve({ foundryProject: false, libs: ['vendor'] })
		expect(forge).not.toHaveBeenCalled()
	})

	it('uses the project directory unchanged for command paths with spaces', () => {
		runSync(loadFoundryConfig('tools folder/forge', '/my project'))
		expect(forge).toHaveBeenCalledWith('tools folder/forge', ['config', '--json'], { cwd: '/my project' })
	})

	it('keeps a library-only response when remappings are omitted', () => {
		reply({ libs: ['lib', 'vendor'] })
		expect(runSync(loadFoundryConfig(true, root))).toEqual({ libs: ['lib', 'vendor'], remappings: {} })
	})

	it('does not propagate unrelated tool settings into the compiler config', () => {
		reply({ libs: [], cacheDir: 'ignored', debug: true, solc_version: '0.8.30', out: 'out' })
		expect(runSync(loadFoundryConfig(true, root))).toStrictEqual({ libs: [], remappings: {} })
	})

	it('allows explicitly null remappings in a tool response', () => {
		reply({ remappings: null, libs: ['contracts'] })
		expect(runSync(loadFoundryConfig(true, root)).remappings).toEqual({})
	})

	it('uses the last duplicate rule from a Forge response', () => {
		reply({ remappings: ['pkg/=first/', 'pkg/=second/'] })
		expect(runSync(loadFoundryConfig(true, root)).remappings).toEqual({ 'pkg/': root + '/second/' })
	})

	it('rejects a non-string row even after successful entries', () => {
		reply({ remappings: ['pkg/=lib/', 42] })
		const error = runSync(flip(loadFoundryConfig(true, root)))
		expect(error._tag).toBe('InvalidRemappingsError')
		expect(error.message).toContain('42')
	})

	it('distinguishes a malformed JSON response from a process failure', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		try {
			forge.mockReturnValue(Buffer.from('not json'))
			expect(runSync(flip(loadFoundryConfig(true, root))).cause).toBeInstanceOf(SyntaxError)
		} finally {
			log.mockRestore()
		}
	})
})

describe('programmatic compiler options', () => {
	it('merges Forge libraries after user libraries with stable deduplication', () => {
		reply({ libs: ['shared', 'forge', 'forge'] })
		expect(resolve({ foundryProject: true, libs: ['user', 'shared'] }).libs).toEqual(['user', 'shared', 'forge'])
	})

	it('gives Forge precedence for shared prefixes without losing user-only entries', () => {
		reply({ remappings: ['pkg/=lib/'] })
		const options = resolve({ foundryProject: true, remappings: { 'pkg/': 'manual/', 'local/': 'src/' } })
		expect(options.remappings).toEqual({ 'pkg/': root + '/lib/', 'local/': 'src/' })
	})

	it('keeps user-selected output settings alongside Forge metadata', () => {
		reply({ cacheDir: 'forge', debug: false, jsonAsConst: [] })
		const options = resolve({ foundryProject: true, debug: true, cacheDir: 'build', jsonAsConst: '*.abi.json' })
		expect(options).toMatchObject({ cacheDir: 'build', debug: true, jsonAsConst: ['*.abi.json'] })
	})

	it('normalizes duplicate user libraries even with no Forge layer', () => {
		expect(resolve({ libs: ['A', 'B', 'A'] }).libs).toEqual(['A', 'B'])
	})

	it('retains the user-provided executable in the resolved config', () => {
		expect(resolve({ foundryProject: 'custom/forge' }).foundryProject).toBe('custom/forge')
	})

	it('resolves relative tool mappings independently for two projects', () => {
		reply({ remappings: ['pkg/=src/'] })
		const config = defineConfig(() => ({ foundryProject: true }))
		expect(runSync(config.configFn('/first')).remappings).toEqual({ 'pkg/': '/first/src/' })
		expect(runSync(config.configFn('/second')).remappings).toEqual({ 'pkg/': '/second/src/' })
	})

	it('does not run Forge while constructing the configuration effect', () => {
		const task = program({ foundryProject: true })
		expect(forge).not.toHaveBeenCalled()
		runSync(task)
		expect(forge).toHaveBeenCalledOnce()
	})

	it('reads fresh tool output on subsequent effect executions', () => {
		const task = program({ foundryProject: true })
		reply({ libs: ['old'] })
		expect(runSync(task).libs).toEqual(['old'])
		reply({ libs: ['new'] })
		expect(runSync(task).libs).toEqual(['new'])
	})

	it('fails validation before attempting to load external metadata', () => {
		const invalid = { foundryProject: true, debug: 1 } as unknown as CompilerConfig
		expect(runSync(flip(program(invalid)))._tag).toBe('InvalidConfigError')
		expect(forge).not.toHaveBeenCalled()
	})

	it('preserves a thrown factory error with the project path', () => {
		const cause = new Error('missing workspace option')
		const task = defineConfig(() => {
			throw cause
		}).configFn(root)
		const error = runSync(flip(task))
		expect(error).toBeInstanceOf(DefineConfigError)
		expect(error).toMatchObject({ name: 'ConfigFnThrowError', _tag: 'ConfigFnThrowError' })
		expect(error.cause).toBe(cause)
		expect(error.message).toContain(root)
	})

	it('retains the original command error through the public wrapper', () => {
		const cause = new Error('tool unavailable')
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		try {
			forge.mockImplementation(() => {
				throw cause
			})
			const error = runSync(flip(program({ foundryProject: true })))
			expect(error.cause).toBe(cause)
			expect(error._tag).toBe('FoundryNotFoundError')
		} finally {
			log.mockRestore()
		}
	})

	it('can run a corrected project after invalid tool remappings', () => {
		const task = program({ foundryProject: true })
		reply({ remappings: ['missing-separator'] })
		expect(runSync(flip(task))._tag).toBe('InvalidRemappingsError')
		reply({ remappings: ['box/=src/'] })
		expect(runSync(task).remappings).toEqual({ 'box/': root + '/src/' })
	})
})
