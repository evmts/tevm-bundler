import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const root = new URL('../', import.meta.url)
const packageName = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).name
const repository = new URL('../../', root)
const sourceBase = 'https://github.com/evmts/tevm-bundler/blob/main/'
const pages = ['README.md', 'docs/README.md', 'docs/globals.md', 'docs/variables/esbuildPluginTevm.md']

describe.each(pages)('%s', (page) => {
	const pageUrl = new URL(page, root)
	const markdown = readFileSync(pageUrl, 'utf8')

	it('imports the plugin from this package', () => {
		const matches = markdown.matchAll(/import \{ esbuildPluginTevm \} from '([^']+)'/g)
		expect([...new Set(Array.from(matches, (match) => match[1]))]).toEqual([packageName])
	})

	it('links to existing files', () => {
		for (const [, link] of markdown.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
			if (!link) continue
			const target = link.startsWith(sourceBase)
				? new URL(link.slice(sourceBase.length), repository)
				: new URL(link, pageUrl)
			if (target.protocol === 'file:') expect(existsSync(target), link).toBe(true)
		}
	})
})

it('documents the scoped TypeScript plugin name', () => {
	const markdown = readFileSync(new URL('docs/variables/esbuildPluginTevm.md', root), 'utf8')
	expect(markdown).toContain('"name": "@tevm/ts-plugin"')
})
