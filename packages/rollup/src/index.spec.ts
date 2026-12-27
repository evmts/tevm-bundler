import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { rollupPluginTevm } from './index.js'

const docs = new URL('../docs/', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

describe('public API', () => {
	it('exports a working plugin factory under the documented name', () => {
		expect(rollupPluginTevm().name).toBe(manifest.name)
	})

	it.each(['README.md', 'globals.md', 'variables/rollupPluginTevm.md'])('uses the public import in %s', (page) => {
		const body = readFileSync(new URL(page, docs), 'utf8')
		expect(body).toContain(`import { rollupPluginTevm } from '${manifest.name}'`)
	})

	it('links to the generated plugin options from the documentation home', () => {
		const home = readFileSync(new URL('README.md', docs), 'utf8')
		const path = 'variables/rollupPluginTevm.md'
		const target = home.match(/\[Plugin options\]\(([^)]+)\)/)?.[1]
		const base = 'https://github.com/evmts/tevm-bundler/blob/main/packages/rollup/docs/'
		expect(new URL(target ?? '', base).href).toBe(base + path)
		expect(existsSync(new URL(path, docs))).toBe(true)
	})
})
