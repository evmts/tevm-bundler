import { existsSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const api = 'docs/variables/WebpackPluginTevm.md'

it.each([
	'README.md',
	'docs/README.md',
	'docs/globals.md',
	api,
	'docs/interfaces/WebpackPluginConstructor.md',
	'src/TevmWebpackConstructor.ts',
])('uses the installed package in %s', (page) => {
	const body = readFileSync(new URL(page, root), 'utf8')
	const imports = [...body.matchAll(/(?:require\(|from )['"](@tevm\/webpack[^'"]*)['"]/g)]
	expect(imports.map((match) => match[1])).toEqual([manifest.name])
})

it('links to the constructor without copying generated pages into the media directory', () => {
	const home = readFileSync(new URL('docs/README.md', root), 'utf8')
	const link = home.match(/\[Constructor\]\(([^)]+)\)/)?.[1]
	const base = 'https://github.com/evmts/tevm-bundler/blob/main/packages/webpack/'
	expect(new URL(link ?? '', `${base}docs/`).href).toBe(base + api)
	expect(existsSync(new URL('docs/_media/docs', root))).toBe(false)
})
