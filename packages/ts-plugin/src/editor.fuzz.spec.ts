import { resolve } from 'node:path'
import type { FileAccessObject } from '@tevm/base-bundler'
import { defaultConfig } from '@tevm/config'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { resolveModuleNameLiteralsDecorator } from './decorators/resolveModuleNameLiterals.js'
import { findContractDefinitionFileNameFromTevmNode } from './utils/findContractDefinitionFileNameFromTevmNode.js'
import { findNode } from './utils/findNode.js'
import { matchesJsonAsConst, resolveJsonAsConst } from './utils/resolveJsonAsConst.js'
import { solidityModuleResolver } from './utils/solidityModuleResolver.js'

const seed = Number(process.env['FUZZ_SEED'] ?? 0x715001) >>> 0
const runs = Math.max(1, Number(process.env['FUZZ_RUNS'] ?? 200))
function check(offset: number, test: (pick: <T>(items: readonly T[]) => T, i: number) => void) {
	let state = (seed + offset) >>> 0
	function pick<T>(items: readonly T[]): T {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return items[Math.floor((state / 4294967296) * items.length)]
	}
	for (let i = 0; i < runs; i++) test(pick, i)
}

const root = resolve('editor-project')
const from = resolve(root, 'app/main.ts')
const info = { project: { getCurrentDirectory: () => root } } as unknown as ts.server.PluginCreateInfo

describe('seeded editor properties', () => {
	it('keeps literal path segments intact under relative resolution', () => {
		check(1, (pick, i) => {
			const folder = pick(['tokens', 'a b', 'réseau', '東京', 'lib.v2'])
			const name = folder + '/Box' + i + '.sol'
			const result = solidityModuleResolver('./' + name, ts, info, from)
			expect(result?.resolvedFileName).toBe(resolve(root, 'app', name))
		})
	})

	it('keeps remapped local targets stable across nested importers', () => {
		check(2, (pick, i) => {
			const folder = pick(['lib/', 'contracts/', 'src/', './shared/', 'node_modules/pkg/'])
			const name = folder + 'Box' + i + '.sol'
			const nested = resolve(root, 'src', 'app' + i, 'main.ts')
			expect(solidityModuleResolver(name, ts, info, nested, { isRemapped: true })?.resolvedFileName).toBe(
				resolve(root, name),
			)
		})
	})

	it('selects sidecars independently in mixed module batches', () => {
		const files = new Set<string>()
		const languageServiceHost = {
			fileExists: (file: string) => files.has(file),
			resolveModuleNameLiterals: (names: readonly ts.StringLiteralLike[]) =>
				names.map(() => ({ resolvedModule: undefined })),
		} as unknown as ts.LanguageServiceHost
		const host = resolveModuleNameLiteralsDecorator(
			{ ...info, languageServiceHost },
			ts,
			{ log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
			defaultConfig,
			{} as FileAccessObject,
		)
		const source = ts.createSourceFile(from, '', ts.ScriptTarget.Latest)
		check(3, (pick, i) => {
			files.clear()
			const names = Array.from({ length: 6 }, (_, j) => './Box' + i + '_' + j + pick(['.sol', '.s.sol', '.ts']))
			const expected = names.map((name) => {
				if (name.endsWith('.ts')) return undefined
				const path = resolve(root, 'app', name)
				const runtime = pick([false, true])
				const declaration = pick([false, true])
				if (runtime) files.add(path + '.ts')
				if (declaration) files.add(path + '.d.ts')
				return path + (runtime ? '.ts' : declaration ? '.d.ts' : '')
			})
			const literals = names.map((name) => ts.factory.createStringLiteral(name))
			const actual = host.resolveModuleNameLiterals?.(literals, from, undefined, {}, source, undefined)
			expect(actual?.map((result) => result.resolvedModule?.resolvedFileName)).toEqual(expected)
		})
	})

	it('agrees on project-relative, absolute and normalized JSON document paths', () => {
		check(4, (pick, i) => {
			const pattern = ['abi/**/*.json']
			const folder = pick(['abi', 'plain'])
			const name = folder + '/' + pick(['', 'v2/', 'nested/deeper/']) + 'Item' + i + pick(['.json', '.ts'])
			const expected = folder === 'abi' && name.endsWith('.json')
			for (const path of [name, resolve(root, name), name.replaceAll('/', '\\')])
				expect(matchesJsonAsConst(pattern, path, root)).toBe(expected)
		})
	})

	it('preserves JSON text exactly through declaration wrapping', () => {
		check(5, (pick, i) => {
			const content = JSON.stringify(
				[{ name: pick(['abc', '猫', '🎶', 'line\nbreak', '"quoted"']), id: i, ok: pick([true, false]) }],
				null,
				pick([0, 2, 4]),
			)
			const host = { getScriptSnapshot: () => ts.ScriptSnapshot.fromString(content) }
			const snapshot = resolveJsonAsConst({ jsonAsConst: ['*.json'] }, 'Box.json', {}, host, ts) as ts.IScriptSnapshot
			const result = snapshot.getText(0, snapshot.getLength())
			expect(result).toBe('export default ' + content + ' as const')
		})
	})

	it('maps every interior cursor in an identifier to its complete text', () => {
		check(6, (pick, i) => {
			const name = 'member' + i
			const code = '// ' + pick(['🌐', '中', 'é', 'note']) + pick(['\r\n', '\n']) + 'Box.read().' + name + '()'
			const file = ts.createSourceFile(from, code, ts.ScriptTarget.Latest, true)
			const start = code.indexOf(name)
			for (let offset = 1; offset < name.length; offset++) expect(findNode(file, start + offset)?.getText()).toBe(name)
		})
	})

	it('queries the receiver position independently of the method group and arguments', () => {
		check(7, (pick, i) => {
			const receiver = 'Contract' + i
			const text =
				'const answer = ' +
				receiver +
				'.' +
				pick(['read', 'write', 'events']) +
				'(' +
				pick(['', '{}', 'options']) +
				').run()'
			const file = ts.createSourceFile(from, text, ts.ScriptTarget.Latest, true)
			const node = findNode(file, text.indexOf('run') + 1)
			if (!node) throw new Error('missing identifier')
			const service = {
				getDefinitionAtPosition: (_name: string, pos: number) => [
					{ fileName: text.slice(pos, pos + receiver.length) + '.sol' },
				],
			}
			expect(findContractDefinitionFileNameFromTevmNode(node, service as unknown as ts.LanguageService, from, ts)).toBe(
				receiver + '.sol',
			)
		})
	})
})
