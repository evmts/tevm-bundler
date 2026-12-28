import { beforeAll, expect, it, vi } from 'vitest'
import type { Solc, SolcOutput } from './index.js'
import { artifact, compile, file, input, local, source } from './testing-utils.local.js'

let compiler: Solc
beforeAll(async () => {
	compiler = await local()
})
const errors = (result: SolcOutput) => result.errors?.filter((e) => e.severity === 'error') ?? []
const bad = 'contract Entry { function broken( }'
const imports = 'import "./Base.sol"; contract Entry is Base {}'
it('syntax failures produce diagnostics without a contracts object', () => {
	const result = compile(bad)
	expect(errors(result)).toMatchObject([{ type: 'ParserError', component: 'general' }])
	expect(result.contracts).toBeUndefined()
})
it('the primary declaration error range points to the unresolved name', () => {
	const body = 'contract Entry { MissingType data; }'
	const diagnostic = errors(compile(body))[0]!
	expect(diagnostic.type).toBe('DeclarationError')
	const { start, end, file: path } = diagnostic.sourceLocation!
	expect(path).toBe(file)
	expect(source(body).slice(start, end)).toBe('MissingType')
})
it('non-ASCII comments use UTF-8 byte positions for subsequent diagnostics', () => {
	const body = '// café 🌱\ncontract Entry { Unknown typeName; }'
	const range = errors(compile(body))[0]!.sourceLocation!
	const bytes = new TextEncoder().encode(source(body))
	expect(new TextDecoder().decode(bytes.slice(range.start, range.end))).toBe('Unknown')
})
it('duplicate declarations include the location of the original definition', () => {
	const diagnostic = errors(compile('contract Entry {} contract Entry {}'))[0]!
	expect(diagnostic.secondarySourceLocations?.[0]).toMatchObject({ file, message: expect.stringContaining('previous') })
	expect(diagnostic.secondarySourceLocations![0]!.start).toBeLessThan(diagnostic.sourceLocation!.start)
})
it('type mismatch diagnostics retain the compiler code and formatted source name', () => {
	const diagnostic = errors(compile('contract Entry { bool active = 12; }'))[0]!
	expect(diagnostic).toMatchObject({
		type: 'TypeError',
		errorCode: expect.stringMatching(/^\d+$/),
		formattedMessage: expect.stringContaining(file),
	})
})
it('independent parser failures keep their individual source filenames', () => {
	const request = input(bad)
	request.sources['Other.sol'] = { content: source('contract Other { uint ; }') }
	expect(
		errors(compiler.compile(request))
			.map((e) => e.sourceLocation?.file)
			.sort(),
	).toEqual([file, 'Other.sol'])
})
it('a pragma outside the bundled compiler range reports a version mismatch', () => {
	const request = input('')
	request.sources[file] = { content: 'pragma solidity <0.8.0; contract Entry {}' }
	expect(errors(compiler.compile(request))[0]?.message).toContain('different compiler version')
})
it('warnings and compiled artifacts coexist for an unused local variable', () => {
	const result = compile('contract Entry { function f() external pure {uint x=1;} }')
	expect(result.errors).toContainEqual(
		expect.objectContaining({ severity: 'warning', message: expect.stringContaining('Unused local variable') }),
	)
	expect(artifact(result).abi).toMatchObject([{ name: 'f' }])
})
it('analysis errors are reported even with no output selection', () => {
	expect(errors(compile('contract Entry { uint x = true; }', {}))).toContainEqual(
		expect.objectContaining({ type: 'TypeError' }),
	)
})
it('missing inputs yield a standard JSON diagnostic', () => {
	const output = compiler.compile({ language: 'Solidity', sources: {} })
	expect(errors(output)[0]).toMatchObject({ type: 'JSONError', message: expect.stringContaining('No input sources') })
})
it('invalid JSON sent in raw mode is returned as a JSON diagnostic', () => {
	const result = JSON.parse(compiler.compile('{')) as SolcOutput
	expect(errors(result)[0]?.type).toBe('JSONError')
})
it('a wrong output selection shape reports a settings error', () => {
	const raw = JSON.stringify({ ...input('contract Entry{}'), settings: { outputSelection: { '*': { '*': 'abi' } } } })
	expect(errors(JSON.parse(compiler.compile(raw)))[0]?.type).toBe('JSONError')
})
it('a parse failure does not affect the next valid call', () => {
	expect(errors(compiler.compile(input(bad)))).not.toHaveLength(0)
	const ok = compiler.compile(input('contract Entry {}'))
	expect(errors(ok)).toEqual([])
	expect(artifact(ok).abi).toEqual([])
})
it('an unsatisfied import reports the original requested name', () => {
	expect(errors(compiler.compile(input(imports)))[0]?.message).toContain('Base.sol')
})
it('the import callback can supply a diagnostic for a missing source', () => {
	const result = compiler.compile(input(imports), { import: () => ({ error: 'fixture unavailable' }) })
	expect(errors(result)[0]).toMatchObject({
		type: 'ParserError',
		message: expect.stringContaining('fixture unavailable'),
	})
})
it('errors in callback-provided source point at the imported file', () => {
	const result = compiler.compile(input(imports), {
		import: () => ({ contents: source('contract Base { bool ok=2; }') }),
	})
	expect(errors(result)[0]?.sourceLocation?.file).toBe('Base.sol')
})
it('inline sources take precedence over the import callback', () => {
	const request = input(imports)
	request.sources['Base.sol'] = { content: source('contract Base { uint public direct; }') }
	const read = vi.fn(() => ({ error: 'not expected' }))
	expect(artifact(compiler.compile(request, { import: read })).abi).toMatchObject([{ name: 'direct' }])
	expect(read).not.toHaveBeenCalled()
})
it('a nested import is relative to the source unit containing it', () => {
	const request = input(imports)
	request.sources = { 'pkg/Entry.sol': request.sources[file]! }
	const read = vi.fn(() => ({ contents: source('contract Base {}') }))
	expect(errors(compiler.compile(request, { import: read }))).toEqual([])
	expect(read.mock.calls).toEqual([['pkg/Base.sol']])
})
it('remappings select the path presented to the callback', () => {
	const request = input('import "lib/Base.sol"; contract Entry is Base {}', undefined, { remappings: ['lib/=vendor/'] })
	const read = vi.fn(() => ({ contents: source('contract Base {}') }))
	expect(errors(compiler.compile(request, { import: read }))).toEqual([])
	expect(read.mock.calls).toEqual([['vendor/Base.sol']])
})
it('two direct imports of the same source share one callback read', () => {
	const read = vi.fn(() => ({ contents: source('contract Base {}') }))
	const result = compiler.compile(
		input('import {Base as A} from "./Base.sol"; import {Base as B} from "./Base.sol"; contract Entry is A {}'),
		{ import: read },
	)
	expect(errors(result)).toEqual([])
	expect(read).toHaveBeenCalledTimes(1)
})
it('subsequent calls may provide changed contents for an identical import', () => {
	const request = input(imports)
	const build = (name: string) =>
		artifact(
			compiler.compile(request, { import: () => ({ contents: source(`contract Base {uint public ${name};}`) }) }),
		).abi
	expect(build('beforeEdit')).toMatchObject([{ name: 'beforeEdit' }])
	expect(build('afterEdit')).toMatchObject([{ name: 'afterEdit' }])
})
it('a missing callback on a later invocation cannot reuse earlier sources', () => {
	const request = input(imports)
	expect(errors(compiler.compile(request, { import: () => ({ contents: source('contract Base {}') }) }))).toEqual([])
	expect(errors(compiler.compile(request))[0]?.message).toContain('Base.sol')
})
it('source URL fallback visits local callback candidates in order', () => {
	const request = input('')
	request.sources[file] = { urls: ['first', 'second', 'third'] }
	const read = vi.fn((path: string) =>
		path === 'second' ? { contents: source('contract Entry {}') } : { error: 'missing' },
	)
	const result = compiler.compile(request, { import: read })
	expect(artifact(result).abi).toEqual([])
	expect(read.mock.calls).toEqual([['first'], ['second']])
})
it('file-specific selection excludes imported contracts but keeps inherited members', () => {
	const result = compiler.compile(input(imports, { [file]: { '*': ['abi'] } }), {
		import: () => ({ contents: source('contract Base {uint public index;}') }),
	})
	expect(Object.keys(result.contracts!)).toEqual([file])
	expect(artifact(result).abi).toMatchObject([{ name: 'index' }])
})
it('a callback failure can be corrected by providing the source on retry', () => {
	const request = input(imports)
	expect(errors(compiler.compile(request, { import: () => ({ error: 'offline' }) }))[0]?.message).toContain('offline')
	request.sources['Base.sol'] = { content: source('contract Base {}') }
	expect(errors(compiler.compile(request))).toEqual([])
})
