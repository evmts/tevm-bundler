import { fail, succeed } from 'effect/Effect'
import { expect, it, vi } from 'vitest'
import { defaultConfig } from '../src/config/withDefaults.js'
import { LoadConfigError, loadConfig } from '../src/loadConfig.js'
import { InvalidTsConfigError } from '../src/tsconfig/loadTsConfig.js'
import { runFixture } from './runFixture.js'

vi.mock('../src/loadConfig.js', { spy: true })

it('loads a valid fixture with the real loader', () => {
	expect(() => runFixture('basic')).not.toThrow()
})

it('rejects an unexpected success for an invalid fixture', () => {
	vi.mocked(loadConfig).mockReturnValueOnce(succeed(defaultConfig))
	expect(() => runFixture('invalid')).toThrow('Expected invalid to fail')
})

it('accepts loader errors only for expected failures', () => {
	const error = new LoadConfigError('test', new InvalidTsConfigError())
	vi.mocked(loadConfig).mockReturnValueOnce(fail(error)).mockReturnValueOnce(fail(error))
	expect(() => runFixture('invalid')).not.toThrow()
	expect(() => runFixture('basic')).toThrow('Invalid tsconfig.json')
})
