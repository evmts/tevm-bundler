import { resolve } from 'node:path'
import type { FileAccessObject } from '@tevm/base-bundler'
import { defaultConfig } from '@tevm/config'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { getScriptKindDecorator } from '../decorators/getScriptKind.js'
import { matchesJsonAsConst, resolveJsonAsConst } from './resolveJsonAsConst.js'

const root = resolve('project')
const file = resolve(root, 'abi/Token.json')
const config = { ...defaultConfig, jsonAsConst: ['abi/**/*.json'] }
const snapshot = ts.ScriptSnapshot.fromString

function editor() {
	const buffers = new Map<string, ts.IScriptSnapshot>()
	const getScriptSnapshot = vi.fn((path: string) => buffers.get(path))
	const getScriptKind = vi.fn(() => ts.ScriptKind.JSON)
	const readFileSync = vi.fn(() => '{"saved":true}')
	const host = { getCurrentDirectory: () => root, getScriptSnapshot, getScriptKind }
	const info = { languageServiceHost: host } as unknown as ts.server.PluginCreateInfo
	const logger = { info: vi.fn(), log: vi.fn(), warn: vi.fn(), error: vi.fn() }
	const decorated = getScriptKindDecorator(info, ts, logger, config, {} as FileAccessObject)
	const get = (name = file): ts.IScriptSnapshot | undefined =>
		resolveJsonAsConst(config, name, { readFileSync }, host, ts)
	const text = () => {
		const result = get()
		return result?.getText(0, result.getLength())
	}
	return { buffers, get, text, getScriptSnapshot, readFileSync, getScriptKind, kind: decorated.getScriptKind }
}

describe('project JSON selection', () => {
	it('matches a file inside a nested deployment directory', () => {
		expect(matchesJsonAsConst(config.jsonAsConst, resolve(root, 'abi/network/Box.json'), root)).toBe(true)
	})

	it('distinguishes matching directory names from common prefixes', () => {
		expect(matchesJsonAsConst(config.jsonAsConst, resolve(root, 'abi-old/Box.json'), root)).toBe(false)
	})

	it('matches a brace pattern for named artifact groups', () => {
		expect(matchesJsonAsConst(['{abi,artifacts}/*.json'], 'artifacts/Token.json')).toBe(true)
	})

	it('allows a single-character wildcard to restrict version labels', () => {
		const patterns = ['abi/v?/Box.json']
		expect(matchesJsonAsConst(patterns, 'abi/v1/Box.json')).toBe(true)
		expect(matchesJsonAsConst(patterns, 'abi/v12/Box.json')).toBe(false)
	})

	it('does not match hidden files through an ordinary wildcard', () => {
		expect(matchesJsonAsConst(['**/*.json'], 'abi/.draft.json')).toBe(false)
	})

	it('can opt in to a hidden folder explicitly', () => {
		expect(matchesJsonAsConst(['.generated/*.json'], '.generated/Box.json')).toBe(true)
	})

	it('does not drop the relative path when a working directory is present', () => {
		expect(matchesJsonAsConst(['abi/*.json'], 'abi/Token.json', root)).toBe(true)
	})

	it('requires the JSON suffix even when a broad pattern matches JSONC', () => {
		expect(matchesJsonAsConst(['abi/*'], 'abi/Box.jsonc')).toBe(false)
	})
})

describe('JSON editor snapshots and parsing mode', () => {
	it('selects TypeScript parsing before the first buffer is opened', () => {
		const { kind, getScriptKind, getScriptSnapshot } = editor()
		expect(kind?.(file)).toBe(ts.ScriptKind.TS)
		expect(getScriptKind).not.toHaveBeenCalled()
		expect(getScriptSnapshot).not.toHaveBeenCalled()
	})

	it('retains JSON parsing for an identically named ordinary document', () => {
		const { kind, getScriptKind } = editor()
		const ordinary = resolve(root, 'data/Token.json')
		expect(kind?.(ordinary)).toBe(ts.ScriptKind.JSON)
		expect(getScriptKind).toHaveBeenCalledWith(ordinary)
	})

	it('reads the saved file with UTF-8 when no editor buffer exists', () => {
		const { text, readFileSync } = editor()
		expect(text()).toBe('export default {"saved":true} as const')
		expect(readFileSync).toHaveBeenCalledWith(file, 'utf8')
	})

	it('keeps an empty editor buffer instead of restoring a saved value', () => {
		const { buffers, text, readFileSync } = editor()
		buffers.set(file, snapshot(''))
		expect(text()).toBe('export default  as const')
		expect(readFileSync).not.toHaveBeenCalled()
	})

	it('uses the complete UTF-16 range of the editor snapshot', () => {
		const { buffers, text } = editor()
		const json = '{"name":"時🌐"}'
		const getText = vi.fn((start: number, end: number) => json.slice(start, end))
		buffers.set(file, { getText, getLength: () => json.length, getChangeRange: () => undefined })
		expect(text()).toContain(json)
		expect(getText).toHaveBeenCalledWith(0, json.length)
	})

	it('keeps line breaks and indentation in a multiline document', () => {
		const { buffers, text } = editor()
		const json = '[\r\n  1,\r\n  2\r\n]'
		buffers.set(file, snapshot(json))
		expect(text()).toBe('export default ' + json + ' as const')
	})

	it('retains number tokens that JSON parsing would round', () => {
		const { buffers, text } = editor()
		buffers.set(file, snapshot('{"id":9007199254740993}'))
		expect(text()).toContain('9007199254740993')
	})

	it('does not unescape literal source characters', () => {
		const { buffers, text } = editor()
		const json = '{"name":"\\u00e9\\n"}'
		buffers.set(file, snapshot(json))
		expect(text()).toContain(json)
	})

	it('returns a fresh declaration without changing previous snapshot contents', () => {
		const { buffers, get, text } = editor()
		buffers.set(file, snapshot('[1]'))
		const first = get()
		buffers.set(file, snapshot('[2]'))
		expect(text()).toBe('export default [2] as const')
		expect(first?.getText(0, first.getLength())).toBe('export default [1] as const')
	})

	it('uses saved content after an editor buffer closes', () => {
		const { buffers, text } = editor()
		buffers.set(file, snapshot('[0]'))
		expect(text()).toContain('[0]')
		buffers.delete(file)
		expect(text()).toContain('"saved":true')
	})

	it('passes through the exact unmatched snapshot with its change history', () => {
		const { buffers, get } = editor()
		const other = resolve(root, 'other.json')
		const original = snapshot('[42]')
		buffers.set(other, original)
		expect(get(other)).toBe(original)
	})

	it('leaves a missing nonmatching file unresolved without a disk read', () => {
		const { get, readFileSync } = editor()
		expect(get(resolve(root, 'missing.json'))).toBeUndefined()
		expect(readFileSync).not.toHaveBeenCalled()
	})
})
