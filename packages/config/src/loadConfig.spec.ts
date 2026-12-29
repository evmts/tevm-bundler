import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flip, runSync } from 'effect/Effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultConfig, loadConfig } from './index.js'
import { LoadConfigError } from './loadConfig.js'

vi.mock('node:child_process', () => ({
	execFileSync: vi.fn(() =>
		Buffer.from(
			JSON.stringify({
				libs: ['lib'],
				remappings: ['@solmate-utils/=lib/solmate/src/utils/'],
			}),
		),
	),
}))

describe(loadConfig.name, () => {
	it('should work in basic case', () => {
		const config = loadConfig(join(__dirname, 'fixtures/basic'))
		expect({
			...runSync(config),
			remappings: Object.fromEntries(
				Object.entries(runSync(config).remappings).map(([a, b]) => [a, b.replace(join(__dirname, '..'), '')]),
			),
		}).toMatchInlineSnapshot(`
			{
			  "cacheDir": ".cache",
			  "debug": false,
			  "foundryProject": false,
			  "jsonAsConst": [],
			  "libs": [
			    "mylib",
			  ],
			  "remappings": {},
			}
		`)
	})

	it('should work with jsconfig', () => {
		const project = mkdtempSync(join(tmpdir(), 'tevm-config-jsconfig-'))
		try {
			writeFileSync(
				join(project, 'jsconfig.json'),
				JSON.stringify({
					compilerOptions: { plugins: [{ name: '@tevm/ts-plugin', cacheDir: '.jsconfig-cache' }] },
				}),
			)
			expect(runSync(loadConfig(project))).toEqual({ ...defaultConfig, cacheDir: '.jsconfig-cache' })
		} finally {
			rmSync(project, { recursive: true, force: true })
		}
	})

	it('should work with jsonc (json with comments)', () => {
		expect(runSync(loadConfig(join(__dirname, 'fixtures/jsonc')))).toMatchInlineSnapshot(`
			{
			  "cacheDir": ".tevm",
			  "debug": false,
			  "foundryProject": false,
			  "jsonAsConst": [],
			  "libs": [],
			  "remappings": {},
			}
		`)
	})

	it('should work with foundry', () => {
		const res = runSync(loadConfig(join(__dirname, 'fixtures/withFoundry')))
		expect({
			...res,
			remappings: Object.fromEntries(
				Object.entries(res.remappings).map(([a, b]) => [a, b.replace(join(__dirname, '..'), '')]),
			),
		}).toMatchInlineSnapshot(`
			{
			  "cacheDir": ".tevm",
			  "debug": false,
			  "foundryProject": true,
			  "jsonAsConst": [],
			  "libs": [
			    "lib",
			  ],
			  "remappings": {
			    "@solmate-utils/": "/src/fixtures/withFoundry/lib/solmate/src/utils/",
			  },
			}
		`)
	})

	it('should load the options of the @tevm/ts-plugin entry in tsconfig.json', () => {
		const fixture = join(__dirname, 'fixtures/tsconfigOptions')
		expect(runSync(loadConfig(fixture))).toEqual({
			cacheDir: '.custom-cache',
			debug: true,
			foundryProject: true,
			jsonAsConst: [],
			libs: ['mylib', 'lib'],
			remappings: {
				'dep/': 'vendor/dep/',
				'@/': `${fixture}/`,
				'@solmate-utils/': join(fixture, 'lib/solmate/src/utils/'),
			},
		})
	})

	it('should throw an error if tsconfig.json does not exist', () => {
		const error = runSync(flip(loadConfig('nonexistentpath')))
		expect(error._tag).toBe('FailedToReadConfigError')
		expect(error.message.replaceAll('\\', '/')).toMatchSnapshot()
	})

	it('should throw an InvalidConfigError when the tsconfig.json is not valid', () => {
		const configEffect = loadConfig(join(__dirname, 'fixtures/invalid'))
		const errorChannel = flip(configEffect)
		const e = runSync(errorChannel)
		expect(e).toBeInstanceOf(LoadConfigError)
		expect(e._tag).toBe('InvalidConfigError')
		expect(e.name).toBe('InvalidConfigError')
	})

	it('should throw a InvalidJsonError when the tsconfig.json is not valid json', () => {
		const configEffect = loadConfig(join(__dirname, 'fixtures/invalidJson'))
		const errorChannel = flip(configEffect)
		const e = runSync(errorChannel)
		expect(e._tag).toBe('InvalidJsonConfigError')
	})

	it('should be able to load a remappings.txt even when foundryConfig is not set', () => {
		const configEffect = loadConfig(join(__dirname, 'fixtures/withRemappingsTxt'))
		const config = runSync(configEffect)
		expect(config.remappings['@solmate-utils/']?.includes('lib/solmate/src/utils/')).toBe(true)
	})
})

describe('loadConfig with remappings.txt', () => {
	const roots: string[] = []
	const createProject = (files: Record<string, string>) => {
		const root = mkdtempSync(join(tmpdir(), 'tevm-config-'))
		roots.push(root)
		for (const [file, content] of Object.entries(files)) writeFileSync(join(root, file), content)
		return root
	}
	afterEach(() => {
		for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
	})

	it.each(['tevm.config.json', 'tevm.json', 'tsconfig.json', 'jsconfig.json'])(
		'does not replace an unreadable %s with mappings',
		(file) => {
			const project = createProject({ 'remappings.txt': '@utils/=vendor/utils/\n' })
			mkdirSync(join(project, file))
			const error = runSync(flip(loadConfig(project)))
			expect(error._tag).toBe('FailedToReadConfigError')
			expect(error.message).toContain(join(project, file))
		},
	)

	const valid = '@utils/=vendor/utils/\n'
	it.each([{ files: [], references: [{ path: './app' }] }, { extends: './tsconfig.base.json' }])(
		'loads standalone remappings without compilerOptions in %j',
		(tsconfig) => {
			const project = createProject({ 'tsconfig.json': JSON.stringify(tsconfig), 'remappings.txt': valid })
			expect(runSync(loadConfig(project)).remappings['@utils/']).toContain('vendor/utils/')
		},
	)

	it('reports unreadable remappings even when a Tevm config exists', () => {
		const project = createProject({ 'tevm.config.json': '{}' })
		mkdirSync(join(project, 'remappings.txt'))
		const error = runSync(flip(loadConfig(project)))
		expect(error).toBeInstanceOf(LoadConfigError)
		expect(error._tag).toBe('InvalidRemappingsError')
		expect(error.message).toContain('remappings.txt')
		expect(error.cause).toMatchObject({ code: 'EISDIR' })
	})

	const noPlugin = JSON.stringify({ compilerOptions: {} })
	const badShape = JSON.stringify({ compilerOptions: { plugins: 'nope' } })

	it.each(['none', 'tsconfig.json', 'jsconfig.json'])('loads standalone remappings with %s', (name) => {
		const project = createProject(
			name === 'none' ? { 'remappings.txt': valid } : { 'remappings.txt': valid, [name]: noPlugin },
		)
		const config = runSync(loadConfig(project))
		expect(config.remappings['@utils/']).toContain('vendor/utils/')
		expect(config.cacheDir).toBe('.tevm')
	})

	it.each([
		['no plugin and no mappings', { 'tsconfig.json': noPlugin }, 'FailedToReadConfigError'],
		['empty remappings', { 'remappings.txt': '' }, 'FailedToReadConfigError'],
		['malformed remappings', { 'remappings.txt': 'not-a-remapping' }, 'InvalidRemappingsError'],

		['invalid tsconfig shape', { 'remappings.txt': valid, 'tsconfig.json': badShape }, 'InvalidConfigError'],
		['malformed tsconfig JSON', { 'remappings.txt': valid, 'tsconfig.json': '{' }, 'InvalidConfigError'],
		['malformed tevm.config.json', { 'remappings.txt': valid, 'tevm.config.json': '{' }, 'InvalidJsonConfigError'],
	] as [string, Record<string, string>, string][])('preserves the error for %s', (_name, files, tag) => {
		const error = runSync(flip(loadConfig(createProject(files))))
		expect(error).toBeInstanceOf(LoadConfigError)
		expect(error._tag).toBe(tag)
	})
})
