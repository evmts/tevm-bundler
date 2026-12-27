import { runSync } from 'effect/Effect'
import { bench, describe } from 'vitest'
import { mergeConfigs, validateUserConfig } from '../src/config/index.js'
import { parseRemappings } from '../src/remappings/parseRemappings.js'
import { getTevmConfigFromTsConfig } from '../src/tsconfig/index.js'

const options = { time: 200, warmupTime: 50, warmupIterations: 5, throws: true }
const indices = Array.from({ length: 128 }, (_, index) => index)
const lines = indices.map((i) => 'pkg' + i + '/=lib/source' + i + '/')
const paths = Object.fromEntries(indices.map((i) => ['pkg' + i + '/*', ['lib/source' + i + '/*', 'alt/*']]))
const compilerOptions = { plugins: [{ name: '@tevm/ts-plugin' }], baseUrl: 'app', paths }
const layers = indices.map((i) => ({
	libs: ['vendor', 'lib' + (i % 8)],
	remappings: { common: 'version' + i, ['prefix' + i]: 'target' + i },
	debug: i % 2 === 0,
}))
const input = { libs: ['lib'], remappings: Object.fromEntries(indices.map((i) => ['prefix' + i, 'target' + i])) }

describe('offline compiler metadata', () => {
	bench(
		'merge 128 layers with shared library roots and aliases',
		() => {
			const config = runSync(mergeConfigs(layers))
			if (config.libs?.length !== 9 || config.remappings?.['common'] !== 'version127' || config.debug !== false)
				throw new Error('incorrect layer precedence')
		},
		options,
	)

	bench(
		'validate 128 explicit aliases',
		() => {
			const config = runSync(validateUserConfig(() => input))
			if (config.remappings?.['prefix127'] !== 'target127' || Object.keys(config.remappings).length !== 128)
				throw new Error('incorrect validation')
		},
		options,
	)

	bench(
		'project TypeScript paths with ordered alternatives',
		() => {
			const config = runSync(getTevmConfigFromTsConfig({ compilerOptions }, '/workspace'))
			if (!config.remappings?.['pkg127/']?.endsWith('/app/lib/source127/')) throw new Error('incorrect alias target')
		},
		options,
	)

	bench(
		'parse 128 project-relative mappings',
		() => {
			const parsed = parseRemappings(lines, '/workspace')
			if ('invalid' in parsed || parsed.remappings['pkg127/'] !== '/workspace/lib/source127/')
				throw new Error('incorrect mapping')
		},
		options,
	)
})
