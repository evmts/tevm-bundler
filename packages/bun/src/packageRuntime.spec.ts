import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { succeed } from 'effect/Effect'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bunPluginTevm } from './index.js'
import { type Hooks, install } from './testing-utils.hooks.js'

vi.mock('./bunFile.js', () => ({ file: vi.fn() }))
vi.mock('@tevm/base-bundler', () => ({ bundler: () => ({}) }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('@tevm/config', () => ({ loadConfig: () => succeed({ cacheDir: 'cache' }), defaultConfig: {} }))
vi.mock('@tevm/solc', () => ({ createSolc: vi.fn() }))

const entry = '@tevm/contract'
let root: string
let app: string
let host: Hooks
function addRuntime(project: string) {
	const dir = join(project, 'node_modules', entry)
	mkdirSync(join(dir, 'dist'), { recursive: true })
	writeFileSync(
		join(dir, 'package.json'),
		JSON.stringify({
			main: './legacy.js',
			exports: {
				'.': { import: './esm.mjs', require: './dist/main.cjs' },
				'./format': './dist/formatter.cjs',
				'./api/*': './dist/*.cjs',
			},
		}),
	)
	for (const file of ['legacy.js', 'esm.mjs', 'dist/main.cjs', 'dist/formatter.cjs', 'dist/page.cjs'])
		writeFileSync(join(dir, file), '')
	return dir
}
beforeEach(async () => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'bun-project-')))
	app = addRuntime(root)
	vi.spyOn(process, 'cwd').mockReturnValue(root)
	host = await install(bunPluginTevm({}))
})
afterEach(() => {
	vi.restoreAllMocks()
	rmSync(root, { recursive: true, force: true })
})

it('resolves the package require condition in preference to its legacy main', () => {
	expect(host.resolve({ path: entry })).toEqual({ path: join(app, 'dist/main.cjs') })
})
it('resolves a renamed package subpath through its export map', () => {
	expect(host.resolve({ path: `${entry}/format` })).toEqual({ path: join(app, 'dist/formatter.cjs') })
})
it('preserves every subpath component when applying a package wildcard export', () => {
	expect(host.resolve({ path: `${entry}/api/page` })).toEqual({ path: join(app, 'dist/page.cjs') })
})
it('an importer-local installation does not replace the active application package', () => {
	const nested = join(root, 'packages', 'preview')
	addRuntime(nested)
	expect(host.resolve({ path: entry, importer: join(nested, 'Page.sol') })?.path).toBe(join(app, 'dist/main.cjs'))
})
it('the same resolver tracks a change of application working directory', () => {
	const other = join(root, 'preview')
	const second = addRuntime(other)
	expect(host.resolve({ path: entry })?.path).toBe(join(app, 'dist/main.cjs'))
	vi.mocked(process.cwd).mockReturnValue(other)
	expect(host.resolve({ path: entry })?.path).toBe(join(second, 'dist/main.cjs'))
})
it('reentry on one build does not suppress a separate build resolver', async () => {
	const second = await install(bunPluginTevm({}))
	let nested: string | undefined
	vi.mocked(process.cwd).mockImplementationOnce(() => {
		nested = second.resolve({ path: `${entry}/format` })?.path
		return root
	})
	expect(host.resolve({ path: entry })?.path).toBe(join(app, 'dist/main.cjs'))
	expect(nested).toBe(join(app, 'dist/formatter.cjs'))
})
it('a project lookup exception resets the guard for the next package request', () => {
	const issue = new Error('workspace closing')
	vi.mocked(process.cwd).mockImplementationOnce(() => {
		throw issue
	})
	expect(() => host.resolve({ path: entry })).toThrow(issue)
	expect(host.resolve({ path: `${entry}/format` })?.path).toBe(join(app, 'dist/formatter.cjs'))
})
it('unrelated nested subpaths defer until the outer lookup finishes', () => {
	const nested: Array<{ path: string } | undefined> = []
	vi.mocked(process.cwd).mockImplementationOnce(() => {
		nested.push(host.resolve({ path: `${entry}/format` }), host.resolve({ path: `${entry}/api/page` }))
		return root
	})
	host.resolve({ path: entry })
	expect(nested).toEqual([undefined, undefined])
	expect(host.resolve({ path: `${entry}/api/page` })?.path).toBe(join(app, 'dist/page.cjs'))
})
