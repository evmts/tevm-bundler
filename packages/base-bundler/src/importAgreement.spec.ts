import { resolve } from 'node:path'
import type { ModuleInfo } from '@tevm/compiler'
import { defaultConfig } from '@tevm/config'
import { runPromise, runSync } from 'effect/Effect'
import { expect, it } from 'vitest'
import { hasCurrentImports } from './hasCurrentImports.js'

const path = (file: string) => resolve('project', file).replaceAll('\\', '/')
const entry = path('src/Entry.sol')
const a = path('src/A.sol')
const b = path('src/B.sol')
const source = 'import "./A.sol";'
const row = (rawCode: string | null, importedIds: string[], id = entry, code: string | null = null): ModuleInfo => ({
	id,
	rawCode,
	code,
	importedIds,
})
const check = async (expected: boolean, rows: ModuleInfo[], remappings: Record<string, string> = {}) => {
	const modules = Object.fromEntries(rows.map((module) => [module.id, module]))
	const config = { ...defaultConfig, remappings, libs: [] }
	expect(runSync(hasCurrentImports(modules, config, true))).toBe(expected)
	expect(await runPromise(hasCurrentImports(modules, config, false))).toBe(expected)
}
it('a graph without modules has no stale edges', () => check(true, []))
it('leaf records do not require retained source text', () => check(true, [row(null, [])]))
it('rewritten text cannot substitute for missing raw text on a non-leaf', () =>
	check(false, [row(null, [a], entry, source)]))
it('a removed import invalidates the cached edge', () => check(false, [row('contract Entry {}', [a])]))
it('an added import invalidates a previously shorter edge list', () =>
	check(false, [row(`${source} import "./B.sol";`, [a])]))
it('import order is part of the cached graph', () => check(false, [row(`${source} import "./B.sol";`, [b, a])]))
it('checks later targets even when the first one is current', () =>
	check(false, [row(`${source} import "./B.sol";`, [a, path('src/Old.sol')])]))
it('two declarations targeting one file retain both edges', () =>
	check(true, [row(`${source} import { A as Other } from "./A.sol";`, [a, a])]))
it('a collapsed duplicate edge does not satisfy two declarations', () =>
	check(false, [row(`${source} import { A } from "./A.sol";`, [a])]))
it('ignores commented imports while retaining the active target', () =>
	check(true, [row(`// import "./B.sol";\n${source} /* import "./B.sol"; */`, [a])]))
it('a string literal containing import text does not add an edge', () =>
	check(true, [row(`${source} string constant note = 'import "./B.sol";';`, [a])]))
it('named and namespace imports are compared by resolved target', () =>
	check(true, [row('import {A as First} from "./A.sol"; import * as Tools from "./B.sol";', [a, b])]))
it('resolves transitive relative names from the importing directory', () =>
	check(true, [
		row('import "./sub/Child.sol";', [path('src/sub/Child.sol')]),
		row(source, [path('src/sub/A.sol')], path('src/sub/Child.sol')),
	]))
it('an unchanged direct edge cannot mask a stale transitive target', () =>
	check(false, [row(source, [a]), row('import "./B.sol";', [path('B.sol')], a)]))
it('detects a missing raw source even after checking a current parent', () =>
	check(false, [row(source, [a]), row(null, [b], a)]))
it('checks a diamond once per recorded importer with a shared leaf', () =>
	check(true, [
		row(`${source} import "./B.sol";`, [a, b]),
		row('import "./Leaf.sol";', [path('src/Leaf.sol')], a),
		row('import "./Leaf.sol";', [path('src/Leaf.sol')], b),
		row(null, [], path('src/Leaf.sol')),
	]))
it('a cycle of current edges terminates without recursive traversal', () =>
	check(true, [row(source, [a]), row('import "./Entry.sol";', [entry], a)]))
it('remaps the original package specifier instead of reading rewritten code', () =>
	check(false, [row('import "pkg/A.sol";', [a], entry, source)], { 'pkg/': `${path('new')}/` }))
it('a matching remapping is valid even without rewritten text', () =>
	check(true, [row('import "pkg/A.sol";', [a])], { 'pkg/': `${path('src')}/` }))
it('a more specific prefix supersedes a general import target', () =>
	check(true, [row('import "pkg/tools/A.sol";', [a])], { 'pkg/': `${path('lib')}/`, 'pkg/tools/': `${path('src')}/` }))
it('resolution failures become a cache miss instead of an effect failure', () => check(false, [row('import "";', [a])]))
