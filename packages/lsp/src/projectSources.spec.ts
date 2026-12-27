import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { either, runSync } from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadProjectConfig } from './loadProjectConfig.js'

// Exercise the editor's config boundary with actual project files. The document
// itself is unsaved, so none of these cases requires a compiler or a server.
let workspace: string
let project: string
const plugin = { name: '@tevm/ts-plugin' }
const write = (name: string, contents: string) => writeFileSync(path.join(project, name), contents)
const json = (name: string, value: unknown) => write(name, JSON.stringify(value))
const tsconfig = (options: object) => json('tsconfig.json', { compilerOptions: { plugins: [plugin], ...options } })
const find = () => loadProjectConfig(path.join(project, 'contracts', 'Draft.sol'))
const load = () => runSync(find())
const failure = () => runSync(either(find()))

beforeEach(() => {
	workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'tevm-lsp-config-')))
	project = path.join(workspace, 'packages', 'app')
	mkdirSync(path.join(project, 'contracts'), { recursive: true })
	writeFileSync(path.join(workspace, 'tevm.config.json'), JSON.stringify({ cacheDir: '.outer', libs: ['outer-lib'] }))
})

afterEach(() => {
	rmSync(workspace, { recursive: true, force: true })
})

describe('editor project source precedence', () => {
	it('recognizes tevm.json in a nested package before the outer workspace', () => {
		json('tevm.json', { libs: ['local'] })
		const result = load()
		expect(result.projectRoot).toBe(project)
		expect(result.config.libs).toEqual([path.join(project, 'local')])
	})

	it('does not merge a legacy tevm.json into the primary config', () => {
		json('tevm.config.json', { cacheDir: '.modern' })
		json('tevm.json', { libs: ['old'] })
		expect(load().config).toMatchObject({ cacheDir: '.modern', libs: [] })
	})

	it('a damaged primary file cannot silently activate a legacy config', () => {
		write('tevm.config.json', '{"libs":')
		json('tevm.json', { cacheDir: '.old' })
		expect(failure()).toMatchObject({ _tag: 'Left', left: { _tag: 'InvalidJsonConfigError' } })
	})

	it('a valid dedicated config does not require a parseable tsconfig', () => {
		json('tevm.config.json', { cacheDir: '.independent' })
		write('tsconfig.json', '{')
		expect(load().config.cacheDir).toBe('.independent')
	})

	it('does not import TypeScript path shortcuts when a dedicated config owns the project', () => {
		json('tevm.json', { debug: true })
		tsconfig({ paths: { '@ts/*': ['typescript/*'] } })
		expect(load().config).toMatchObject({ debug: true, remappings: {} })
	})

	it('a JavaScript workspace with the plugin supplies the editor project root', () => {
		json('jsconfig.json', { compilerOptions: { plugins: [{ ...plugin, libs: ['js-lib'] }] } })
		expect(load()).toMatchObject({ projectRoot: project, config: { libs: [path.join(project, 'js-lib')] } })
	})

	it('honors jsconfig precedence when both editor configs register the plugin', () => {
		json('jsconfig.json', { compilerOptions: { plugins: [{ ...plugin, cacheDir: '.js' }] } })
		tsconfig({ plugins: [{ ...plugin, cacheDir: '.ts' }] })
		expect(load().config.cacheDir).toBe('.js')
	})

	it('a similarly named plugin cannot claim the contract directory', () => {
		tsconfig({ plugins: [{ name: '@tevm/ts-plugin-preview' }], baseUrl: 'local' })
		expect(load()).toMatchObject({ projectRoot: workspace, config: { cacheDir: '.outer' } })
	})

	it('selects Tevm among unrelated plugins and ignores plugin-only project metadata', () => {
		tsconfig({
			plugins: [
				{ name: 'other', debug: false },
				{ ...plugin, project: './tsconfig.json', debug: true },
			],
		})
		expect(load()).toMatchObject({ projectRoot: project, config: { debug: true } })
	})

	it('an invalid recognized plugin option blocks fallback to outer settings', () => {
		tsconfig({ plugins: [{ ...plugin, libs: 'vendor' }] })
		expect(failure()).toMatchObject({ _tag: 'Left', left: { _tag: 'InvalidConfigError' } })
	})

	it('malformed compiler paths cannot be ignored as a missing project', () => {
		tsconfig({ paths: { '@contracts/*': 'contracts/*' } })
		expect(failure()).toMatchObject({ _tag: 'Left', left: { _tag: 'InvalidConfigError' } })
	})
})

describe('editor import bases', () => {
	it('keeps the plugin library relative to the project while placing baseUrl first', () => {
		tsconfig({ baseUrl: 'src', plugins: [{ ...plugin, libs: ['vendor'] }] })
		expect(load().config.libs).toEqual([path.join(project, 'src'), path.join(project, 'vendor')])
	})

	it('resolves wildcard aliases against baseUrl exactly once', () => {
		tsconfig({ baseUrl: 'src', paths: { '@contracts/*': ['solidity/*'] } })
		expect(load().config.remappings).toEqual({ '@contracts/': path.join(project, 'src', 'solidity') + '/' })
	})

	it('preserves a single-file alias without a directory suffix', () => {
		tsconfig({ paths: { IERC20: ['interfaces/IERC20.sol'] } })
		expect(load().config.remappings).toEqual({ IERC20: path.join(project, 'interfaces', 'IERC20.sol') })
	})

	it('maps a bare wildcard target to the TypeScript base directory', () => {
		tsconfig({ baseUrl: 'src', paths: { '@app/*': ['*'] } })
		expect(load().config.remappings).toEqual({ '@app/': path.join(project, 'src') + '/' })
	})

	it('uses the first configured path target without probing the filesystem', () => {
		tsconfig({ paths: { '@token/*': ['primary/*', 'alternative/*'] } })
		expect(load().config.remappings).toEqual({ '@token/': path.join(project, 'primary') + '/' })
	})

	it('merges plugin mappings with paths, preferring paths on an exact prefix conflict', () => {
		tsconfig({
			plugins: [{ ...plugin, remappings: { '@a/': 'old/', '@b/': 'keep/' } }],
			paths: { '@a/*': ['new/*'] },
		})
		expect(load().config.remappings).toEqual({ '@a/': project + '/new/', '@b/': project + '/keep/' })
	})
})

describe('remappings.txt as editor project configuration', () => {
	it('a remappings-only package owns its cache and resolves against the mapping file', () => {
		write('remappings.txt', '@dep/=deps/\n')
		expect(load()).toMatchObject({
			projectRoot: project,
			config: { cacheDir: '.tevm', libs: [], remappings: { '@dep/': project + '/deps/' } },
		})
	})

	it('a whitespace-only remappings file cannot mask the workspace config', () => {
		write('remappings.txt', ' \t\r\n\n ')
		expect(load().projectRoot).toBe(workspace)
	})

	it('a non-Tevm tsconfig does not prevent discovery of sibling remappings', () => {
		tsconfig({ plugins: [{ name: 'other' }] })
		write('remappings.txt', 'math/=vendor/math/')
		expect(load()).toMatchObject({
			projectRoot: project,
			config: { remappings: { 'math/': project + '/vendor/math/' } },
		})
	})

	it('local remappings override colliding JSON targets without resetting other JSON options', () => {
		json('tevm.config.json', { cacheDir: '.build', remappings: { 'a/': 'old/', 'b/': 'lib/' } })
		write('remappings.txt', 'a/=local/')
		expect(load().config).toMatchObject({
			cacheDir: '.build',
			remappings: { 'a/': project + '/local/', 'b/': project + '/lib/' },
		})
	})

	it('a remappings file target stays relative to the package even with a TypeScript baseUrl', () => {
		tsconfig({ baseUrl: 'src', paths: { 'src/*': ['*'] } })
		write('remappings.txt', 'dep/=vendor/')
		expect(load().config.remappings).toEqual({ 'dep/': project + '/vendor/', 'src/': project + '/src/' })
	})

	it('an invalid local mapping prevents partial settings from reaching the editor', () => {
		json('tevm.config.json', { libs: ['vendor'] })
		write('remappings.txt', 'math/=math/\nbroken')
		expect(failure()).toMatchObject({ _tag: 'Left', left: { _tag: 'InvalidRemappingsError' } })
	})

	it('a valid remappings file cannot hide malformed TypeScript options', () => {
		write('tsconfig.json', '{"compilerOptions":')
		write('remappings.txt', 'dep/=vendor/')
		expect(failure()).toMatchObject({ _tag: 'Left', left: { _tag: 'InvalidConfigError' } })
	})

	it('clearing the final mapping restores the enclosing workspace on the next read', () => {
		write('remappings.txt', 'local/=pkg/')
		expect(load().projectRoot).toBe(project)
		write('remappings.txt', '')
		expect(load()).toMatchObject({ projectRoot: workspace, config: { libs: [path.join(workspace, 'outer-lib')] } })
	})
})
