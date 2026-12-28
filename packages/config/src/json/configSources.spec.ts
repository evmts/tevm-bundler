import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flip, runSync } from 'effect/Effect'
import { afterEach, describe, expect, it } from 'vitest'
import { InvalidTsConfigError, loadTsConfig } from '../tsconfig/loadTsConfig.js'
import { FailedToReadConfigError, InvalidJsonConfigError, isMissingFile, loadJsonConfig } from './loadJsonConfig.js'

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function project(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), 'tevm-sources-'))
	roots.push(root)
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
	return root
}
const primary = 'tevm.config.json'
const legacy = 'tevm.json'
const legacyOptions = '{"cacheDir":"legacy"}'
const readTs = (compilerOptions: unknown) =>
	loadTsConfig(project({ 'tsconfig.json': JSON.stringify({ compilerOptions }) }))

describe('Tevm document loading', () => {
	it('selects the primary file without inheriting fields from an older document', () => {
		const root = project({ [primary]: '{"debug":true}', [legacy]: legacyOptions })
		expect(runSync(loadJsonConfig(root))).toStrictEqual({ debug: true })
	})

	it('reads a legacy file without requiring a separate compiler configuration', () => {
		expect(runSync(loadJsonConfig(project({ [legacy]: legacyOptions })))).toStrictEqual({ cacheDir: 'legacy' })
	})

	it('does not consult a malformed legacy file if the primary is valid', () => {
		expect(runSync(loadJsonConfig(project({ [primary]: '{}', [legacy]: '{' })))).toStrictEqual({})
	})

	it('preserves the parser failure from the preferred file', () => {
		const error = runSync(flip(loadJsonConfig(project({ [primary]: '{', [legacy]: legacyOptions }))))
		expect(error).toBeInstanceOf(InvalidJsonConfigError)
		expect(error.cause).toMatchObject({ _tag: 'ParseJsonError' })
	})

	it('does not retry a schema error against a valid legacy document', () => {
		const root = project({ [primary]: '{"debug":1}', [legacy]: legacyOptions })
		expect(runSync(flip(loadJsonConfig(root)))._tag).toBe('InvalidConfigError')
	})

	it('returns an unreadable preferred document as an I/O error', () => {
		const root = project({ [legacy]: legacyOptions })
		mkdirSync(join(root, primary))
		const error = runSync(flip(loadJsonConfig(root)))
		expect(error).toBeInstanceOf(FailedToReadConfigError)
		expect(error.cause).toMatchObject({ code: 'EISDIR' })
		expect(isMissingFile(error.cause)).toBe(false)
		expect(error.message).toBe(`Failed to read ${join(root, primary)}`)
	})

	it.each(['tsconfig.json', 'jsconfig.json'])('names an unreadable %s', (name) => {
		const root = project({})
		mkdirSync(join(root, name))
		expect(runSync(flip(loadTsConfig(root))).message).toBe(`Failed to read ${join(root, name)}`)
	})

	it('provides the missing legacy path when neither candidate is present', () => {
		const root = project({})
		const error = runSync(flip(loadJsonConfig(root)))
		expect(error.cause).toMatchObject({ path: join(root, legacy) })
		expect(isMissingFile(error.cause)).toBe(true)
		expect(error.message).toBe(`Failed to find tevm.config.json ${root}`)
	})

	it('reads the chosen file at execution time', () => {
		const root = project({})
		const task = loadJsonConfig(root)
		writeFileSync(join(root, primary), '{"debug":true}')
		expect(runSync(task)).toEqual({ debug: true })
	})

	it('preserves JSON string contents that resemble comments', () => {
		const cacheDir = 'build//version/*pattern*/'
		const root = project({ [primary]: JSON.stringify({ cacheDir }) })
		expect(runSync(loadJsonConfig(root)).cacheDir).toBe(cacheDir)
	})

	it('does not interpret a message containing ENOENT as a file-system code', () => {
		expect(isMissingFile(new Error('ENOENT'))).toBe(false)
	})
})

describe('compiler document decoding', () => {
	it('chooses jsconfig when both compiler documents are present', () => {
		const root = project({
			'tsconfig.json': '{"compilerOptions":{"baseUrl":"ts"}}',
			'jsconfig.json': '{"compilerOptions":{"baseUrl":"js"}}',
		})
		expect(runSync(loadTsConfig(root)).compilerOptions.baseUrl).toBe('js')
	})

	it('preserves the jsconfig parse error instead of silently loading tsconfig', () => {
		const root = project({ 'tsconfig.json': '{}', 'jsconfig.json': '{' })
		expect(runSync(flip(loadTsConfig(root)))).toBeInstanceOf(InvalidTsConfigError)
	})

	it('defaults an omitted compilerOptions object without exposing top-level metadata', () => {
		const root = project({ 'tsconfig.json': '{"include":["src"]}' })
		expect(runSync(loadTsConfig(root))).toStrictEqual({ compilerOptions: {} })
	})

	it('filters unrelated compiler switches while retaining all path alternatives', () => {
		const paths = { pkg: ['src/one', 'src/two'] }
		expect(runSync(readTs({ strict: true, target: 'esnext', paths }))).toStrictEqual({ compilerOptions: { paths } })
	})

	it('requires a string plugin name before extracting Tevm options', () => {
		expect(runSync(flip(readTs({ plugins: [{ debug: true }] })))).toBeInstanceOf(InvalidTsConfigError)
	})

	it('retains nested opaque options on third-party plugins', () => {
		const plugins = [{ name: 'other', options: { items: [true, 2, 'three'] } }]
		expect(runSync(readTs({ plugins })).compilerOptions.plugins).toEqual(plugins)
	})

	it('requires a directory string for baseUrl', () => {
		expect(runSync(flip(readTs({ baseUrl: false })))).toBeInstanceOf(InvalidTsConfigError)
	})

	it('rejects a single path string instead of an alternatives list', () => {
		expect(runSync(flip(readTs({ paths: { token: 'Token.sol' } })))).toBeInstanceOf(InvalidTsConfigError)
	})

	it('checks every alternative even when the first one is valid', () => {
		expect(runSync(flip(readTs({ paths: { token: ['Box.sol', 42] } })))).toBeInstanceOf(InvalidTsConfigError)
	})

	it('retains empty path lists for alias projection', () => {
		expect(runSync(readTs({ paths: { unused: [] } })).compilerOptions.paths).toEqual({ unused: [] })
	})
})
