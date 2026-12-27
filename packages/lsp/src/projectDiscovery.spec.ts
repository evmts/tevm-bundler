import path from 'node:path'
import { either, fail, runSync, succeed } from 'effect/Effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadProjectConfig } from './loadProjectConfig.js'

const fixture = vi.hoisted(() => ({
	read: vi.fn(),
	defaults: { libs: [], remappings: {}, cacheDir: '.tevm' },
}))
vi.mock('@tevm/config', () => ({ loadConfig: fixture.read, defaultConfig: fixture.defaults }))

const root = path.resolve('workspace with spaces')
const dir = path.join(root, 'app', 'src')
const file = path.join(dir, 'Token.sol')
const config = { libs: ['vendor'], remappings: { '@lib/': 'packages/lib/' }, cacheDir: '.custom' }
const missing = fail({ _tag: 'FailedToReadConfigError' })
const read = () => runSync(loadProjectConfig(file))
const visits = () => fixture.read.mock.calls.map(([directory]) => directory)

beforeEach(() => {
	fixture.read.mockReset().mockImplementation((name: string) => (name === root ? succeed(config) : missing))
})

describe('project discovery', () => {
	it('walks from the document directory and stops at the first config', () => {
		expect(read().projectRoot).toBe(root)
		expect(visits()).toEqual([dir, path.dirname(dir), root])
	})

	it('resolves relative file names before asking the config loader', () => {
		const relative = path.relative(process.cwd(), file)
		expect(runSync(loadProjectConfig(relative)).projectRoot).toBe(root)
		expect(visits()[0]).toBe(dir)
	})

	it('normalizes a dotted editor path before choosing a search origin', () => {
		runSync(loadProjectConfig(dir + '/old/.././Token.sol'))
		expect(visits()[0]).toBe(dir)
	})

	it('a nearer config with empty settings shadows all outer settings', () => {
		fixture.read.mockReturnValueOnce(succeed(fixture.defaults))
		expect(read()).toEqual({ projectRoot: dir, config: fixture.defaults })
		expect(visits()).toEqual([dir])
	})

	it('does not swallow a config parse failure or fall back to the workspace', () => {
		const error = { _tag: 'InvalidJsonConfigError', message: 'bad options' }
		fixture.read.mockReturnValueOnce(missing).mockReturnValueOnce(fail(error))
		expect(runSync(either(loadProjectConfig(file)))).toMatchObject({ _tag: 'Left', left: error })
		expect(visits()).toEqual([dir, path.dirname(dir)])
	})

	it('still accepts configuration at the filesystem root', () => {
		const top = path.parse(root).root
		fixture.read.mockImplementation((name: string) => (name === top ? succeed(config) : missing))
		expect(read().projectRoot).toBe(top)
		expect(visits().at(-1)).toBe(top)
	})

	it('a failed search at the filesystem root terminates after one read', () => {
		const top = path.parse(root).root
		expect(runSync(loadProjectConfig(path.join(top, 'Entry.sol')))).toEqual({
			projectRoot: top,
			config: fixture.defaults,
		})
		expect(visits()).toEqual([top])
	})

	it('fallback retains the original document directory across multiple misses', () => {
		fixture.read.mockReturnValue(missing)
		expect(read()).toEqual({ projectRoot: dir, config: fixture.defaults })
		expect(new Set(visits()).size).toBe(visits().length)
	})

	it('detects a newly created config without restarting the language service', () => {
		expect(read().projectRoot).toBe(root)
		fixture.read.mockReturnValueOnce(succeed({ ...config, cacheDir: '.new' }))
		expect(read()).toMatchObject({ projectRoot: dir, config: { cacheDir: '.new' } })
	})

	it('removing a nested config switches the library base back to its parent', () => {
		fixture.read.mockReturnValueOnce(succeed(config))
		expect(read().config.libs).toEqual([path.join(dir, 'vendor')])
		expect(read().config.libs).toEqual([path.join(root, 'vendor')])
	})
})

describe('workspace-relative configuration', () => {
	it('normalizes dotted library paths but preserves library search order', () => {
		fixture.read.mockReturnValueOnce(succeed({ ...config, libs: ['lib/../src', './vendor', '.'] }))
		expect(read().config.libs).toEqual([path.join(dir, 'src'), path.join(dir, 'vendor'), dir])
	})

	it('keeps absolute libraries outside the project alongside local libraries', () => {
		const shared = path.join(root, 'shared')
		fixture.read.mockReturnValueOnce(succeed({ ...config, libs: [shared, 'lib'] }))
		expect(read().config.libs).toEqual([shared, path.join(dir, 'lib')])
	})

	it('preserves both overlapping remapping prefixes and trailing separators', () => {
		const remappings = { '@lib/': 'lib/', '@lib/math/': 'alt/math/' }
		fixture.read.mockReturnValueOnce(succeed({ ...config, remappings }))
		expect(read().config.remappings).toEqual({ '@lib/': dir + '/lib/', '@lib/math/': dir + '/alt/math/' })
	})

	it('a partial filename prefix gains no trailing separator', () => {
		fixture.read.mockReturnValueOnce(succeed({ ...config, remappings: { Token: 'artifacts/TokenV2' } }))
		expect(read().config.remappings).toEqual({ Token: dir + '/artifacts/TokenV2' })
	})

	it('absolute remapping targets survive verbatim including a final separator', () => {
		const target = path.join(root, 'shared') + path.sep
		fixture.read.mockReturnValueOnce(succeed({ ...config, remappings: { 'shared/': target } }))
		expect(read().config.remappings).toEqual({ 'shared/': target })
	})

	it('preserves literal dollar signs and spaces in a remapping target', () => {
		fixture.read.mockReturnValueOnce(succeed({ ...config, remappings: { '@dep/': 'v $1/$&/' } }))
		expect(read().config.remappings).toEqual({ '@dep/': dir + '/v $1/$&/' })
	})

	it('keeps non-path compiler options untouched', () => {
		fixture.read.mockReturnValueOnce(succeed({ ...config, debug: true, optimizer: { runs: 900 } }))
		expect(read().config).toMatchObject({ debug: true, optimizer: { runs: 900 }, cacheDir: '.custom' })
	})

	it('a config shared by two document roots is never rebased in place', () => {
		fixture.read.mockReturnValue(succeed(config))
		const first = read()
		const second = runSync(loadProjectConfig(path.join(root, 'Other.sol')))
		expect(first.config.remappings).toEqual({ '@lib/': dir + '/packages/lib/' })
		expect(second.config.remappings).toEqual({ '@lib/': root + '/packages/lib/' })
		expect(config.libs).toEqual(['vendor'])
		expect(config.remappings).toEqual({ '@lib/': 'packages/lib/' })
	})
})
