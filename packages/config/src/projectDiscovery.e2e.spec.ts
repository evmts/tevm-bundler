import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flip, runPromise, runSync } from 'effect/Effect'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultConfig, defineConfig, loadConfig } from './index.js'
import { LoadConfigError } from './loadConfig.js'

const roots: string[] = []
afterEach(() => {
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const primary = 'tevm.config.json'
const legacy = 'tevm.json'
const ts = 'tsconfig.json'
const js = 'jsconfig.json'
const mappings = 'remappings.txt'
const plugin = (options: object, compilerOptions: object = {}) => ({
	compilerOptions: { plugins: [{ name: '@tevm/ts-plugin', ...options }], ...compilerOptions },
})

function project(files: Record<string, unknown>) {
	const root = mkdtempSync(join(tmpdir(), 'tevm-discovery-'))
	roots.push(root)
	const write = (name: string, value: unknown) =>
		writeFileSync(join(root, name), typeof value === 'string' ? value : JSON.stringify(value))
	for (const [name, content] of Object.entries(files)) write(name, content)
	const task = loadConfig(root)
	return { root, write, read: () => runSync(task), error: () => runSync(flip(task)), task }
}

describe('public project discovery', () => {
	it('uses an explicit empty project instead of inherited editor options', () => {
		const { read } = project({ [primary]: {}, [ts]: plugin({ cacheDir: 'ignored', debug: true }) })
		expect(read()).toStrictEqual(defaultConfig)
	})

	it('prefers legacy Tevm settings to editor plugin settings', () => {
		const { read } = project({ [legacy]: { cacheDir: 'legacy' }, [js]: plugin({ cacheDir: 'editor' }) })
		expect(read().cacheDir).toBe('legacy')
	})

	it('ignores a malformed compiler file when an explicit project is sufficient', () => {
		expect(project({ [primary]: { debug: true }, [ts]: '{' }).read().debug).toBe(true)
	})

	it('normalizes a JSONC document to the same result as the programmatic API', () => {
		const { read, root } = project({ [primary]: '{\n// generated\n"libs":["lib","lib"],"jsonAsConst":"*.json",\n}' })
		const direct = defineConfig(() => ({ libs: ['lib', 'lib'], jsonAsConst: '*.json' }))
		expect(read()).toEqual(runSync(direct.configFn(root)))
	})

	it('projects editor aliases and preserves user-specified library order', () => {
		const { root, read } = project({
			[ts]: plugin({ libs: ['vendor', 'lib'] }, { baseUrl: 'src', paths: { '@box/*': ['contracts/*'] } }),
		})
		expect(read()).toMatchObject({
			libs: [join(root, 'src'), 'vendor', 'lib'],
			remappings: { '@box/': root + '/src/contracts/' },
		})
	})

	it('removes plugin-only editor metadata from the final configuration', () => {
		const { read } = project({ [js]: plugin({ debug: true, editorOnly: { enabled: true } }) })
		expect(read()).toStrictEqual({ ...defaultConfig, debug: true })
	})

	it('retains the public error type and source path for an invalid plugin setting', () => {
		const { root, error } = project({ [ts]: plugin({ jsonAsConst: 5 }) })
		const result = error()
		expect(result).toBeInstanceOf(LoadConfigError)
		expect(result.message).toContain(root)
		expect(result._tag).toBe('InvalidConfigError')
	})

	it('does not select a TypeScript plugin hidden by an active jsconfig without one', () => {
		const { error } = project({ [js]: { compilerOptions: {} }, [ts]: plugin({ debug: true }) })
		expect(error()._tag).toBe('FailedToReadConfigError')
	})

	it('keeps non-overlapping aliases while overriding JSON mappings from text', () => {
		const { read, root } = project({ [primary]: { remappings: { a: 'one', b: 'two' } }, [mappings]: 'a=three\nc=four' })
		expect(read().remappings).toEqual({ a: root + '/three', b: 'two', c: root + '/four' })
	})

	it('lets text mappings override an alias shared by a plugin and compiler paths', () => {
		const { read, root } = project({
			[ts]: plugin({ remappings: { 'pkg/': 'user/' } }, { paths: { 'pkg/*': ['editor/*'] } }),
			[mappings]: 'pkg/=text/',
		})
		expect(read().remappings).toEqual({ 'pkg/': root + '/text/' })
	})

	it('uses the project root for text mappings even with a compiler baseUrl', () => {
		const { read, root } = project({ [ts]: plugin({}, { baseUrl: 'src' }), [mappings]: 'local/=lib/' })
		expect(read()).toMatchObject({ libs: [join(root, 'src')], remappings: { 'local/': root + '/lib/' } })
	})

	it('does not turn editor paths into Tevm aliases without an active plugin', () => {
		const { read, root } = project({
			[ts]: { compilerOptions: { baseUrl: 'src', paths: { foo: ['Box.sol'] } } },
			[mappings]: 'bar=Bar.sol',
		})
		expect(read()).toStrictEqual({ ...defaultConfig, remappings: { bar: root + '/Bar.sol' } })
	})

	it('reports the project error before parsing a malformed mappings file', () => {
		expect(project({ [primary]: { libs: 1 }, [mappings]: 'malformed' }).error()._tag).toBe('InvalidConfigError')
	})

	it('reports a malformed mappings line alongside a valid plugin', () => {
		const { error } = project({ [js]: plugin({ debug: true }), [mappings]: 'a=b\nbad-entry' })
		expect(error()).toMatchObject({ _tag: 'InvalidRemappingsError', message: expect.stringContaining('bad-entry') })
	})
})

describe('reloading a project', () => {
	it('switches to a newly created primary file on the next evaluation', () => {
		const { read, write } = project({ [ts]: plugin({ cacheDir: 'plugin' }) })
		expect(read().cacheDir).toBe('plugin')
		write(primary, { cacheDir: 'project' })
		expect(read().cacheDir).toBe('project')
	})

	it('falls back to the legacy file after removing an override', () => {
		const { root, read } = project({ [primary]: { debug: false }, [legacy]: { debug: true } })
		expect(read().debug).toBe(false)
		unlinkSync(join(root, primary))
		expect(read().debug).toBe(true)
	})

	it('drops obsolete aliases without changing earlier results', () => {
		const { read, write, root } = project({ [primary]: {}, [mappings]: 'old=old/' })
		const before = read()
		write(mappings, 'new=new/')
		expect(read().remappings).toEqual({ new: root + '/new/' })
		expect(before.remappings).toEqual({ old: root + '/old/' })
	})

	it('recovers after fixing an invalid document', () => {
		const { error, write, read } = project({ [primary]: '{' })
		expect(error()._tag).toBe('InvalidJsonConfigError')
		write(primary, { jsonAsConst: 'abi/*.json' })
		expect(read().jsonAsConst).toEqual(['abi/*.json'])
	})

	it('reports malformed changes rather than reusing a last good value', () => {
		const { read, error, write } = project({ [primary]: { cacheDir: 'build' } })
		expect(read().cacheDir).toBe('build')
		write(primary, { cacheDir: 42 })
		expect(error()._tag).toBe('InvalidConfigError')
	})

	it('isolates concurrent projects with identical file names and relative targets', async () => {
		const a = project({ [mappings]: 'pkg/=lib/' })
		const b = project({ [mappings]: 'pkg/=lib/' })
		const [left, right] = await Promise.all([runPromise(a.task), runPromise(b.task)])
		expect(left.remappings).toEqual({ 'pkg/': a.root + '/lib/' })
		expect(right.remappings).toEqual({ 'pkg/': b.root + '/lib/' })
	})
})
