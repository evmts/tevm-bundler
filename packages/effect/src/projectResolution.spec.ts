import { mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Effect } from 'effect'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
	CouldNotResolveImportError,
	CreateRequireError,
	createRequireEffect,
	fileExists,
	RequireError,
	resolveAsync,
	resolveSync,
} from './index.js'
import { project } from './testing-utils.project.js'

let fixture: ReturnType<typeof project>
beforeEach(() => {
	fixture = project()
})
afterEach(() => {
	fixture.remove()
})

const resolutions: Array<[string, string, string, string[]]> = [
	['implicit JavaScript extension', './adapter', 'adapter.js', ['.js']],
	['explicit non-JavaScript extension', './adapter.sol', 'adapter.sol', ['.js']],
	['custom Solidity extension', './adapter', 'adapter.sol', ['.sol']],
	['folder index', './lib', 'lib/index.js', ['.js']],
	['explicit folder index', './lib/index', 'lib/index.json', ['.json']],
	['nested package main', './lib', 'lib/src/start.js', ['.js']],
	['scoped dependency', '@demo/thing', 'node_modules/@demo/thing/index.js', ['.js']],
	['dependency subpath', 'thing/feature', 'node_modules/thing/feature.cjs', ['.cjs']],
	['literal space', './file name', 'file name.js', ['.js']],
	['literal unicode', './café', 'café.ts', ['.ts']],
	['dot-prefixed file', './.config', '.config.json', ['.json']],
	['compound extension', './contract', 'contract.sol.ts', ['.sol.ts']],
	['exact filename before an appended extension', './index', 'index', ['.js']],
	['first requested extension', './choice', 'choice.ts', ['.ts', '.js']],
	['custom index extension', './nested', 'nested/index.cjs', ['.mjs', '.cjs']],
]
it.each(resolutions)(
	'sync and async resolution agree with the project layout for %s',
	async (_, id, target, extensions) => {
		const expected = fixture.put(target, '')
		if (target === 'lib/src/start.js') fixture.put('lib/package.json', '{"main":"src/start.js"}')
		if (id === './choice') fixture.put('choice.js', '')
		if (target === 'index') fixture.put('index.js', '')
		const options = { basedir: fixture.root, extensions }
		const before = [...extensions]
		expect(Effect.runSync(resolveSync(id, options))).toBe(expected)
		expect(await Effect.runPromise(resolveAsync(id, options))).toBe(expected)
		expect(extensions).toEqual(before)
	},
)
const missing: Array<[string, string, string[]]> = [
	['omitted extension', './contract', ['.js']],
	['directory without index', './empty', ['.js']],
	['missing nested dependency', '@demo/absent', ['.js']],
	['missing local module', './not-there', ['.ts']],
	['omitted directory index extension', './sol', ['.js']],
]
it.each(missing)('reports the request and basedir in both failure channels for %s', async (_, id, extensions) => {
	fixture.put('contract.sol', '')
	fixture.put('sol/index.sol', '')
	mkdirSync(join(fixture.root, 'empty'))
	const options = { basedir: fixture.root, extensions }
	const sync = Effect.runSync(Effect.flip(resolveSync(id, options)))
	const asyncFailure = await Effect.runPromise(Effect.flip(resolveAsync(id, options)))
	for (const failure of [sync, asyncFailure]) {
		expect(failure).toBeInstanceOf(CouldNotResolveImportError)
		expect(failure.cause).toMatchObject({ code: 'MODULE_NOT_FOUND' })
		expect(failure.message).toContain(id)
		expect(failure.message).toContain(fixture.root)
	}
	expect(sync.message).toBe(asyncFailure.message)
})
const relative = (base: string) => Effect.runSync(createRequireEffect(join(fixture.root, base, 'consumer.cjs')))
const modules: Array<[string, string, string, unknown]> = [
	['zero', 'a.json', '0', 0],
	['false', 'a.json', 'false', false],
	['null', 'a.json', 'null', null],
	['a JSON array', 'list.json', '[0,false]', [0, false]],
	['an object with Unicode keys', '字.json', '{"π":"月"}', { π: '月' }],
	['a CommonJS entry', 'lib.cjs', 'module.exports = {count: 4}', { count: 4 }],
]
it.each(modules)('the require effect returns %s without conversion', (_, name, contents, expected) => {
	fixture.put(name, contents)
	expect(Effect.runSync(relative('.')(`./${name}`))).toStrictEqual(expected)
})
it('bases a loader on a file URL even when the file name contains spaces', () => {
	const url = pathToFileURL(join(fixture.root, 'some dir', 'entry.mjs')).href
	fixture.put('some dir/config.json', '{"compiler":"solc"}')
	expect(Effect.runSync(Effect.runSync(createRequireEffect(url))('./config.json'))).toEqual({ compiler: 'solc' })
})
it('two callers use their own relative module location', () => {
	fixture.put('one/config.json', '1')
	fixture.put('two/config.json', '2')
	expect([relative('one'), relative('two')].map((load) => Effect.runSync(load('./config.json')))).toEqual([1, 2])
})
it('an invalid loader base retains the failing location and node cause', () => {
	const err = Effect.runSync(Effect.flip(createRequireEffect('relative/entry.js')))
	expect(err).toBeInstanceOf(CreateRequireError)
	expect(err.message).toContain('relative/entry.js')
	expect(err.cause).toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
})
it('an absent module is reported when invoking the loader', () => {
	const err = Effect.runSync(Effect.flip(relative('.')('./missing.json')))
	expect(err).toBeInstanceOf(RequireError)
	expect(err.cause).toMatchObject({ code: 'MODULE_NOT_FOUND' })
	expect(err.message).toContain('./missing.json')
})
it('reports syntax diagnostics from a malformed data file', () => {
	fixture.put('bad.json', '{"broken":')
	const err = Effect.runSync(Effect.flip(relative('.')('./bad.json')))
	expect(err).toBeInstanceOf(RequireError)
	expect(err.cause).toMatchObject({ name: 'SyntaxError' })
})
it('postpones reading the module until the returned effect executes', () => {
	const work = relative('.')('./late.json')
	fixture.put('late.json', 'true')
	expect(Effect.runSync(work)).toBe(true)
})
it('rechecks a missing file when the effect is run after creation', async () => {
	const work = fileExists(join(fixture.root, 'entry'))
	expect(await Effect.runPromise(work)).toBe(false)
	fixture.put('entry', '')
	expect(await Effect.runPromise(work)).toBe(true)
})
it('does not cache existence after deletion', async () => {
	const path = fixture.put('entry', 'content'),
		work = fileExists(path)
	expect(await Effect.runPromise(work)).toBe(true)
	rmSync(path)
	expect(await Effect.runPromise(work)).toBe(false)
})
it('observes a move at both the old and new locations', async () => {
	const old = fixture.put('entry', 'content'),
		next = join(fixture.root, 'next')
	const checks = Effect.all([fileExists(old), fileExists(next)], { concurrency: 2 })
	expect(await Effect.runPromise(checks)).toEqual([true, false])
	renameSync(old, next)
	expect(await Effect.runPromise(checks)).toEqual([false, true])
})
it('tests existence for directories as well as files', async () => {
	expect(await Effect.runPromise(fileExists(fixture.root))).toBe(true)
})
it('treats a non-directory parent as absent', async () => {
	const file = fixture.put('single', 'content')
	expect(await Effect.runPromise(fileExists(join(file, 'child')))).toBe(false)
})
it('checks a name literally when it contains a bracketed segment', async () => {
	fixture.put('v.json', '{}')
	const name = '[v].json'
	expect(await Effect.runPromise(fileExists(join(fixture.root, name)))).toBe(false)
	expect(await Effect.runPromise(fileExists(fixture.put(name, '{}')))).toBe(true)
})
it('defers the initial access check until the effect executes', async () => {
	const work = fileExists(join(fixture.root, 'pending'))
	fixture.put('pending', '')
	expect(await Effect.runPromise(work)).toBe(true)
})
it('accepts both composed and decomposed Unicode spellings as supplied', async () => {
	const first = fixture.put('café.json', '{}')
	const second = fixture.put('cafe\u0301.json', '{}')
	expect(await Effect.runPromise(Effect.all([fileExists(first), fileExists(second)]))).toEqual([true, true])
})
