import { resolve } from 'node:path'
import type { FileAccessObject } from '@tevm/base-bundler'
import type { Cache } from '@tevm/bundler-cache'
import { defaultConfig } from '@tevm/config'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { getScriptSnapshotDecorator } from './getScriptSnapshot.js'

const { compile } = vi.hoisted(() => ({ compile: vi.fn() }))
vi.mock('@tevm/base-bundler', () => ({
	bundler: (_config: unknown, _logger: unknown, files: FileAccessObject) => ({
		resolveDtsSync: (...args: unknown[]) => compile(files, ...args),
	}),
}))

const root = resolve('src/test/fixtures')
const entry = resolve(root, 'HelloWorld2.sol')
const other = resolve(root, 'BadCompile.sol')
const base = resolve(root, 'Base.sol')
const library = resolve(root, 'Library.sol')

function project() {
	const versions = new Map<string, string>([
		[entry, 'entry'],
		[other, 'other'],
		[base, 'base'],
		[library, 'lib'],
	])
	const getScriptVersion = vi.fn((name: string) => versions.get(name) ?? '0')
	const getScriptSnapshot = vi.fn((_name: string) => ts.ScriptSnapshot.fromString('raw source'))
	const readFileSync = vi.fn((_name: string, _encoding: string) => 'contents')
	const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() }
	const info = { languageServiceHost: { getScriptVersion, getScriptSnapshot, getCurrentDirectory: () => root } }
	const host = getScriptSnapshotDecorator({} as Cache)(
		info as unknown as ts.server.PluginCreateInfo,
		ts,
		logger,
		defaultConfig,
		{ readFileSync } as unknown as FileAccessObject,
	)
	const plan = { reads: [] as string[], sources: [] as string[], error: false }
	compile.mockReset().mockImplementation((files: FileAccessObject) => {
		for (const name of plan.reads) files.readFileSync(name, 'utf8')
		if (plan.error) throw new Error('cannot compile')
		return {
			code: 'export const value = 1',
			solcInput: { sources: Object.fromEntries(plan.sources.map((name) => [name, {}])) },
		}
	})
	const refresh = (file = entry) => host.getScriptSnapshot(file)
	const version = (file = entry) => host.getScriptVersion(file)
	return { plan, refresh, version, versions, getScriptSnapshot, getScriptVersion, readFileSync, logger }
}

describe('declaration dependency tracking', () => {
	it('does not compile to answer a version query before first use', () => {
		const { version } = project()
		expect(version()).toBe('entry')
		expect(compile).not.toHaveBeenCalled()
	})

	it('does not track the entry file as its own import', () => {
		const { plan, refresh, version } = project()
		plan.sources = [entry]
		plan.reads = [entry]
		refresh()
		expect(version()).toBe('entry')
	})

	it('observes files read by the compiler even when absent from its result', () => {
		const { plan, refresh, version, versions } = project()
		plan.reads = [base]
		refresh()
		const first = version()
		versions.set(base, 'changed')
		expect(version()).not.toBe(first)
	})

	it('tracks transitive sources returned from a cache hit without reads', () => {
		const { plan, refresh, version, versions } = project()
		plan.sources = [entry, base, library]
		refresh()
		const first = version()
		versions.set(library, 'changed')
		expect(version()).not.toBe(first)
	})

	it('combines read dependencies and compiler sources in discovery order', () => {
		const { plan, refresh, version } = project()
		plan.reads = [library]
		plan.sources = [base]
		refresh()
		expect(JSON.parse(version())).toEqual(['entry', 'lib', 'base'])
	})

	it('polls a shared import just once even if read repeatedly', () => {
		const { plan, refresh, version, getScriptVersion } = project()
		plan.reads = [base, base]
		plan.sources = [base, entry]
		refresh()
		version()
		expect(getScriptVersion.mock.calls).toEqual([[entry], [base]])
	})

	it('ignores non-Solidity support files opened during compilation', () => {
		const { plan, refresh, version, readFileSync } = project()
		plan.reads = ['tevm.config.json']
		refresh()
		expect(readFileSync).toHaveBeenCalledWith('tevm.config.json', 'utf8')
		expect(version()).toBe('entry')
	})

	it('keeps root edits visible while all imported versions stay fixed', () => {
		const { plan, refresh, version, versions } = project()
		plan.sources = [base]
		refresh()
		const first = version()
		versions.set(entry, 'edited')
		expect(version()).not.toBe(first)
	})

	it('does not poll unrelated documents', () => {
		const { plan, refresh, version, versions } = project()
		plan.sources = [base]
		refresh()
		const first = version()
		versions.set(other, 'edited')
		expect(version()).toBe(first)
	})

	it('discards removed imports on a fresh snapshot', () => {
		const { plan, refresh, version } = project()
		plan.sources = [base]
		refresh()
		plan.sources = []
		refresh()
		expect(version()).toBe('entry')
	})

	it('replaces a dependency when a different import takes its place', () => {
		const { plan, refresh, version } = project()
		plan.reads = [base]
		refresh()
		plan.reads = [library]
		refresh()
		expect(JSON.parse(version())).toEqual(['entry', 'lib'])
	})

	it('does not mix the dependency sets of two entry files', () => {
		const { plan, refresh, version, versions } = project()
		plan.reads = [base]
		refresh()
		plan.reads = [library]
		refresh(other)
		const first = version()
		const second = version(other)
		versions.set(base, 'updated')
		expect(version()).not.toBe(first)
		expect(version(other)).toBe(second)
	})

	it('preserves the dependency list when a different document is passed through', () => {
		const { plan, refresh, version } = project()
		plan.sources = [base]
		refresh()
		refresh('main.ts')
		expect(JSON.parse(version())).toEqual(['entry', 'base'])
	})

	it('keeps punctuation in opaque version tokens unambiguous', () => {
		const { plan, refresh, version, versions } = project()
		plan.sources = [base]
		versions.set(entry, 'foo,bar')
		versions.set(base, 'baz')
		refresh()
		const first = version()
		versions.set(entry, 'foo')
		versions.set(base, 'bar,baz')
		expect(version()).not.toBe(first)
	})

	it('tracks imports read before a failed compilation', () => {
		const { plan, refresh, version, versions } = project()
		plan.error = true
		plan.reads = [base]
		refresh()
		const first = version()
		versions.set(base, 'repaired')
		expect(version()).not.toBe(first)
	})

	it('allows successful compilation after an earlier failure', () => {
		const { plan, refresh, logger } = project()
		plan.error = true
		const failed = refresh()
		expect(failed?.getText(0, failed.getLength())).toBe('export {}')
		plan.error = false
		const repaired = refresh()
		expect(repaired?.getText(0, repaired.getLength())).toBe('export const value = 1')
		expect(logger.error).toHaveBeenCalledTimes(2)
	})

	it('can refresh from a result without compiler input', () => {
		const { refresh, version } = project()
		compile.mockReturnValueOnce({ code: 'export type Foo = string' })
		const result = refresh()
		expect(result?.getText(0, result.getLength())).toBe('export type Foo = string')
		expect(version()).toBe('entry')
	})

	it('registers the original buffer before asking for declarations', () => {
		const { getScriptSnapshot, refresh } = project()
		refresh()
		expect(getScriptSnapshot.mock.calls).toEqual([[entry]])
		expect(getScriptSnapshot.mock.invocationCallOrder[0]).toBeLessThan(compile.mock.invocationCallOrder[0])
	})

	it('resolves normal contracts using the editor project root without ASTs or bytecode', () => {
		const { refresh } = project()
		refresh()
		expect(compile).toHaveBeenCalledWith(expect.anything(), entry, root, false, false)
	})

	it('does not cache a completed result in the host across source changes', () => {
		const { refresh, versions } = project()
		refresh()
		versions.set(entry, 'new')
		compile.mockReturnValueOnce({ code: 'export const updated = true' })
		const result = refresh()
		expect(result?.getText(0, result.getLength())).toContain('updated')
	})
})
