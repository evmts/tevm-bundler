import { resolve } from 'node:path'
import { flip, runPromise, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { resolveImports } from './resolveImports.js'
import { resolveImportPath } from './utils/resolveImportPath.js'

const entry = '/project/src/App.sol'
const lookup = (id: string, mappings: Record<string, string>) =>
	runSync(resolveImportPath(entry, id, mappings, [], true))
const bindings = (source: string, mappings: Record<string, string> = {}) =>
	runSync(resolveImports(entry, source, mappings, [], true))

describe('binding import prefixes', () => {
	it('an explicit mapping takes precedence over a relative source path', () => {
		expect(lookup('./local/Token.sol', { './local/': '/generated/' })).toBe('/generated/Token.sol')
	})

	it('an exact filename mapping can change the extension and basename', () => {
		expect(lookup('Alias', { Alias: '/api/Public.sol' })).toBe('/api/Public.sol')
	})

	it('substitutes a partial basename prefix without inserting a separator', () => {
		expect(lookup('v1Token.sol', { v1: '/api/Legacy' })).toBe('/api/LegacyToken.sol')
	})

	it('accepts a matching prefix with its separator supplied by the original import', () => {
		expect(lookup('pkg/src/A.sol', { pkg: '/lib/pkg' })).toBe('/lib/pkg/src/A.sol')
	})

	it('matches prefixes literally even when they contain punctuation', () => {
		expect(lookup('@scope/a+b.v2/Token.sol', { '@scope/a+b.v2/': '/v2/' })).toBe('/v2/Token.sol')
	})

	it('only the leading occurrence of a mapping key is substituted', () => {
		expect(lookup('pkg/pkg/Token.sol', { 'pkg/': '/lib/' })).toBe('/lib/pkg/Token.sol')
	})

	it('never applies another mapping recursively to the resolved target', () => {
		expect(lookup('math/A.sol', { 'math/': '/pkg/', '/pkg/': '/other/' })).toBe('/pkg/A.sol')
	})

	it('distinguishes case-sensitive package labels', () => {
		const labels = { 'erc/': '/lower/', 'ERC/': '/upper/' }
		expect(lookup('ERC/Token.sol', labels)).toBe('/upper/Token.sol')
	})

	it('relative remapping roots use the tool working directory rather than the importing file', () => {
		expect(lookup('alias/A.sol', { 'alias/': 'vendor/' })).toBe(resolve('vendor/A.sol').replaceAll('\\', '/'))
	})

	it('normalizes backslash separators in the mapping target before joining the suffix', () => {
		expect(lookup('@pkg/A.sol', { '@pkg/': '/libs\\pkg\\' })).toBe('/libs/pkg/A.sol')
	})

	it('remappings use the literal source prefix even if a longer key appears later in the path', () => {
		expect(lookup('pkg/nested/math/A.sol', { 'pkg/': '/vendor/', 'nested/math/': '/elsewhere/' })).toBe(
			'/vendor/nested/math/A.sol',
		)
	})
})

describe('binding decoded source imports', () => {
	it('escaped package labels are decoded before prefix selection', () => {
		expect(bindings('import "\\x40lib/A.sol";', { '@lib/': '/vendor/' })).toEqual([
			{ original: '@lib/A.sol', updated: '/vendor/A.sol', absolute: '/vendor/A.sol' },
		])
	})

	it('local classification uses the decoded leading dot', () => {
		expect(bindings('import "\\u002e/A.sol";')[0]).toEqual({
			original: './A.sol',
			updated: '/project/src/A.sol',
			absolute: '/project/src/A.sol',
		})
	})

	it('preserves the decoded original spelling independently of normalized disk paths', () => {
		expect(bindings('import ".\\\\lib\\\\A.sol";')[0]).toEqual({
			original: '.\\lib\\A.sol',
			updated: '/project/src/lib/A.sol',
			absolute: '/project/src/lib/A.sol',
		})
	})

	it('uses the complete decoded label across a physical line continuation', () => {
		const [item] = bindings('import "pa\\\r\nck/A.sol";', { 'pack/': '/deps/' })
		expect(item).toEqual({ original: 'pack/A.sol', updated: '/deps/A.sol', absolute: '/deps/A.sol' })
	})

	it('an import containing only a physical continuation fails as an empty specifier', () => {
		const error = runSync(flip(resolveImports(entry, 'import "\\\n";', {}, [], true)))
		expect(error._tag).toBe('ImportDoesNotExistError')
	})

	it('keeps separate source spellings even when normalization gives the same id', () => {
		const rows = bindings('import "./A.sol"; import "./lib/../A.sol";')
		expect(rows.map((item) => item.original)).toEqual(['./A.sol', './lib/../A.sol'])
		expect(rows.map((item) => item.updated)).toEqual(['/project/src/A.sol', '/project/src/A.sol'])
	})

	it('resolves each alias clause exactly once, not once per imported symbol', async () => {
		const source = 'import { A, B as C, D } from "./Many.sol"; import * as Other from "./Other.sol";'
		const rows = await runPromise(resolveImports(entry, source, {}, [], false))
		expect(rows.map((item) => item.original)).toEqual(['./Many.sol', './Other.sol'])
	})
})
