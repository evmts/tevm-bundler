import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rspackPluginTevm } from './index.js'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('package.json'))

describe('public Rspack plugin', () => {
	it('creates an independent plugin per call', () => {
		const plugin = rspackPluginTevm()
		expect(plugin).not.toBe(rspackPluginTevm())
		expect(plugin.apply).toBeTypeOf('function')
	})

	it.each(['README.md', 'docs/README.md', 'docs/globals.md', 'docs/variables/rspackPluginTevm.md'])(
		'uses the published plugin name and an ESM config in %s',
		(page) => {
			const text = read(page)
			const config = text.match(/```(?:js|javascript)\n(\/\/ rspack\.config\.mjs\n[\s\S]*?)```/)?.[1]
			expect(config).toContain(`import { rspackPluginTevm } from '${manifest.name}'`)
			expect(config).toContain('export default')
			expect(config).not.toMatch(/module\.exports|__dirname|require\(/)
			for (const [, specifier] of text.matchAll(/import \{ rspackPluginTevm \} from '([^']+)'/g)) {
				expect(specifier).toBe(manifest.name)
			}
		},
	)

	it('links to the generated plugin options from the documentation home', () => {
		const home = read('docs/README.md')
		const path = 'variables/rspackPluginTevm.md'
		const target = home.match(/\[Plugin options\]\(([^)]+)\)/)?.[1]
		const base = 'https://github.com/evmts/tevm-bundler/blob/main/packages/rspack/docs/'
		expect(new URL(target ?? '', base).href).toBe(base + path)
		expect(existsSync(new URL(`../docs/${path}`, import.meta.url))).toBe(true)
	})
})
