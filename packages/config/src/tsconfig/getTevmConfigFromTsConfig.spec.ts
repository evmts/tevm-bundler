import { flip, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { InvalidConfigError } from '../config/index.js'
import { getTevmConfigFromTsConfig, NoPluginInTsConfigFoundError } from './getTevmConfigFromTsConfig.js'

describe(getTevmConfigFromTsConfig, () => {
	it('should return the expected ResolvedConfig', async () => {
		let tevmConfig = {
			name: '@tevm/ts-plugin',
			libs: ['lib1', 'lib2'],
		}
		let config = {
			compilerOptions: {
				plugins: [
					{
						name: 'css-modules-typescript-loader',
					},
					tevmConfig,
				],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({ ...tevmConfig, remappings: {} })
		// remove lib should still work
		tevmConfig = {
			name: '@tevm/ts-plugin',
			libs: undefined,
		} as any
		config = {
			compilerOptions: {
				plugins: [
					{
						name: 'css-modules-typescript-loader',
					},
					tevmConfig,
				],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({ ...tevmConfig, remappings: {} })
	})
	it.each([
		{ label: 'absent from', libs: ['lib1', 'lib2'] },
		{ label: 'already in', libs: ['lib1', '/path/to/config/src', 'lib2'] },
	])('resolves aliases and puts baseUrl first when it is $label libs', ({ libs }) => {
		const configPath = '/path/to/config'
		const baseDir = `${configPath}/src`
		const tevmConfig = { name: '@tevm/ts-plugin', libs }
		const config = {
			compilerOptions: {
				baseUrl: './src',
				paths: { '@/*': ['./*'] },
				plugins: [{ name: 'css-modules-typescript-loader' }, tevmConfig],
			},
		}

		expect(runSync(getTevmConfigFromTsConfig(config, configPath))).toEqual({
			...tevmConfig,
			remappings: { '@/': `${baseDir}/` },
			libs: [baseDir, 'lib1', 'lib2'],
		})
	})

	it('uses the first target when a TypeScript path mapping has ordered alternatives', () => {
		const config = {
			compilerOptions: {
				paths: {
					'@lib/*': ['./src/*', './generated/*'],
				},
				plugins: [{ name: '@tevm/ts-plugin' }],
			},
		}

		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({
			name: '@tevm/ts-plugin',
			remappings: { '@lib/': '/path/to/config/src/' },
		})
	})

	it('resolves bare wildcard targets against baseUrl and preserves exact file aliases', () => {
		const config = {
			compilerOptions: {
				baseUrl: './src',
				paths: { '@/*': ['*'], '@token': ['./Token.sol'], 'lib/': ['./lib/'], '@dir': ['./dir/'] },
				plugins: [{ name: '@tevm/ts-plugin' }],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/project')).remappings).toEqual({
			'@/': '/project/src/',
			'@token': '/project/src/Token.sol',
			'lib/': '/project/src/lib/',
			'@dir': '/project/src/dir/',
		})
	})

	it('should handle complex path mappings correctly', async () => {
		const tevmConfig = {
			name: '@tevm/ts-plugin',
			libs: ['lib1', 'lib2'],
		}
		const config = {
			compilerOptions: {
				baseUrl: './src',
				paths: {
					// Path with no trailing wildcard
					'@components': ['./components'],
					// Path with trailing wildcard
					'@utils/*': ['./utils/*'],
					// Path with dot notation - actual implementation keeps the dot
					'@styles/*': ['../styles/*'],
					// Test for line 41: Path with trailing wildcard to test replace
					'components/*': ['./components/*'],
					// We'll type cast this to any when passing to the function
					'unknown/*': undefined as any,
					// We'll type cast this to any when passing to the function
					'undefinedpath/*': [undefined, './some/path'] as any,
				},
				plugins: [tevmConfig],
			},
		}
		const result = runSync(getTevmConfigFromTsConfig(config as any, '/path/to/config'))

		// Check that paths are properly processed
		expect(result.remappings?.['@components']).toBeDefined()
		expect(result.remappings?.['@utils/']).toBeDefined()
		expect(result.remappings?.['@styles/']).toBeDefined()
		expect(result.remappings?.['components/']).toBeDefined() // For line 41 coverage

		// The actual implementation doesn't transform ../styles to /styles
		// It preserves the path structure from the original config
		expect(result.remappings?.['@styles/']).toEqual('/path/to/config/styles/')

		// Check that components/ was properly processed (trailing wildcard removed, line 41)
		expect(result.remappings?.['components/']).toEqual('/path/to/config/src/components/')

		// For line 61 - cases with undefined values
		expect(result.remappings?.['unknown/']).toEqual('') // undefined value
		expect(result.remappings?.['undefinedpath/']).toEqual('') // undefined first element in array
	})
	it('should add baseUrl to lib if it exists', async () => {
		const tevmConfig = {
			name: '@tevm/ts-plugin',
			libs: ['lib1', 'lib2'],
		}
		const config = {
			compilerOptions: {
				baseUrl: './src',
				plugins: [
					{
						name: 'css-modules-typescript-loader',
					},
					tevmConfig,
				],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({
			...tevmConfig,
			remappings: {},
			libs: ['/path/to/config/src', ...tevmConfig.libs],
		})
	})

	it('should handle the case when baseUrl exists but no user remappings', async () => {
		const tevmConfig = {
			name: '@tevm/ts-plugin',
			remappings: { 'existing/': '/path/to/existing/' },
		}
		const config = {
			compilerOptions: {
				baseUrl: './src',
				plugins: [tevmConfig],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({
			...tevmConfig,
			remappings: { 'existing/': '/path/to/existing/' },
			libs: ['/path/to/config/src'],
		})
	})
	it('should ignore plugin entry keys that are not tevm options', () => {
		const config = {
			compilerOptions: {
				plugins: [{ name: '@tevm/ts-plugin', project: '../', libs: ['lib1'] }],
			},
		}
		expect(runSync(getTevmConfigFromTsConfig(config, '/path/to/config'))).toEqual({
			name: '@tevm/ts-plugin',
			libs: ['lib1'],
			remappings: {},
		})
	})
	it('should reject a tevm option with an invalid value', () => {
		const config = {
			compilerOptions: {
				plugins: [{ name: '@tevm/ts-plugin', project: '../', libs: 'lib1' }],
			},
		}
		expect(runSync(flip(getTevmConfigFromTsConfig(config, '/path/to/config')))).toBeInstanceOf(InvalidConfigError)
	})
	it.each([
		{ label: 'missing', compilerOptions: { baseUrl: '.' } },
		{ label: 'empty', compilerOptions: { plugins: [] } },
	])('reports a $label plugin list', ({ compilerOptions }) => {
		const error = runSync(flip(getTevmConfigFromTsConfig({ compilerOptions }, '/path/to/config')))
		expect(error).toBeInstanceOf(NoPluginInTsConfigFoundError)
		expect(error.message).toBe('No compilerOptions.plugins in tsconfig')
	})

	it('rejects a similarly named plugin instead of treating it as @tevm/ts-plugin', () => {
		const plugins = [{ name: 'css-modules-typescript-loader' }, { name: '@tevm/ts-plugin-extra' }]
		const config = { compilerOptions: { plugins } }
		expect(runSync(flip(getTevmConfigFromTsConfig(config, '/path/to/config')))).toBeInstanceOf(
			NoPluginInTsConfigFoundError,
		)
	})
})
