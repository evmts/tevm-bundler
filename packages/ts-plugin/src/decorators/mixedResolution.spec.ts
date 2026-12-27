import { resolve } from 'node:path'
import type { FileAccessObject } from '@tevm/base-bundler'
import { defaultConfig } from '@tevm/config'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { solidityModuleResolver } from '../utils/solidityModuleResolver.js'
import { resolveModuleNameLiteralsDecorator } from './resolveModuleNameLiterals.js'

const root = resolve('editor-project')
const from = resolve(root, 'app/client.ts')
const source = ts.createSourceFile(from, '', ts.ScriptTarget.Latest, true)
const box = resolve(root, 'app/Box.sol')
const fallback = { resolvedFileName: resolve(root, 'fallback.ts'), extension: ts.Extension.Ts }

function project(remappings: Record<string, string> = {}, mode: 'legacy' | 'modern' | 'both' = 'modern') {
	const files = new Set<string>()
	const fileExists = vi.fn((file: string) => files.has(file))
	const error = vi.fn()
	const modern = vi.fn((names: readonly ts.StringLiteralLike[]) =>
		names.map(({ text }) => ({
			resolvedModule: text === 'missing' ? undefined : { ...fallback, originalPath: text },
		})),
	)
	const legacy = vi.fn((names: string[]) => names.map((name) => (name === 'missing' ? undefined : fallback)))
	const info = {
		project: { getCurrentDirectory: () => root },
		languageServiceHost: {
			fileExists,
			resolveModuleNameLiterals: mode === 'legacy' ? undefined : modern,
			resolveModuleNames: mode === 'modern' ? undefined : legacy,
		},
	} as unknown as ts.server.PluginCreateInfo
	const host = resolveModuleNameLiteralsDecorator(
		info,
		ts,
		{ error, info: vi.fn(), warn: vi.fn(), log: vi.fn() },
		{ ...defaultConfig, remappings },
		{} as FileAccessObject,
	)
	const batch = (...names: string[]) =>
		host.resolveModuleNameLiterals?.(
			names.map((name) => ts.factory.createStringLiteral(name)),
			from,
			undefined,
			{},
			source,
			undefined,
		) ?? []
	const old = (...names: string[]) => host.resolveModuleNames?.(names, from, undefined, undefined, {}, source) ?? []
	const one = (name: string) => batch(name)[0]?.resolvedModule
	return { files, fileExists, info, error, modern, legacy, batch, old, one }
}

describe('language service resolution batches', () => {
	it('preserves positions around an unresolved import and a Solidity override', () => {
		const { batch } = project()
		expect(batch('first', './Box.sol', 'missing', 'last').map((item) => item.resolvedModule)).toEqual([
			{ ...fallback, originalPath: 'first' },
			{ extension: ts.Extension.Dts, isExternalLibraryImport: false, resolvedFileName: box },
			undefined,
			{ ...fallback, originalPath: 'last' },
		])
	})

	it('preserves an opaque resolution object for other plugins', () => {
		const { batch, modern } = project()
		const result = batch('virtual')
		expect(result[0]).toBe(modern.mock.results[0].value[0])
	})

	it('forwards a whole mixed batch exactly once to the previous resolver', () => {
		const { batch, modern } = project()
		batch('./Box.sol', 'plain', './Box.sol')
		expect(modern).toHaveBeenCalledTimes(1)
		expect(modern.mock.calls[0][0].map((x) => x.text)).toEqual(['./Box.sol', 'plain', './Box.sol'])
	})

	it('uses modern resolution when both host hooks exist', () => {
		const { batch, modern, legacy } = project({}, 'both')
		batch('virtual')
		expect(modern).toHaveBeenCalledOnce()
		expect(legacy).not.toHaveBeenCalled()
	})

	it('uses the TypeScript sidecar ahead of declarations when both exist', () => {
		const { files, one, fileExists } = project()
		files.add(box + '.ts').add(box + '.d.ts')
		expect(one('./Box.sol')).toMatchObject({ extension: ts.Extension.Ts, resolvedFileName: box + '.ts' })
		expect(fileExists.mock.calls).toEqual([[box + '.ts']])
	})

	it('detects a newly generated declaration without recreating the resolver', () => {
		const { files, one } = project()
		expect(one('./Box.sol')?.resolvedFileName).toBe(box)
		files.add(box + '.d.ts')
		expect(one('./Box.sol')).toMatchObject({ extension: ts.Extension.Dts, resolvedFileName: box + '.d.ts' })
	})

	it('returns to the Solidity source after a sidecar is deleted', () => {
		const { files, one } = project()
		files.add(box + '.ts')
		expect(one('./Box.sol')?.resolvedFileName).toBe(box + '.ts')
		files.clear()
		expect(one('./Box.sol')?.resolvedFileName).toBe(box)
	})

	it('does not pick a runtime JavaScript file as a TypeScript declaration', () => {
		const { files, one } = project()
		files.add(box + '.js')
		expect(one('./Box.sol')?.resolvedFileName).toBe(box)
	})

	it('does not probe sidecars for a direct declaration import', () => {
		const { one, fileExists } = project()
		expect(one('./Box.sol.d.ts')).toMatchObject(fallback)
		expect(fileExists).not.toHaveBeenCalled()
	})

	it('uses remapped sidecars at the project root instead of the importer directory', () => {
		const { files, one } = project({ '@lib/': './shared/' })
		const actual = resolve(root, 'shared/Box.sol.ts')
		files.add(actual).add(resolve(root, 'app/shared/Box.sol.ts'))
		expect(one('@lib/Box.sol')?.resolvedFileName).toBe(actual)
	})

	it('uses the longest prefix even when the more general rule is first', () => {
		const { one } = project({ '@pkg/': 'lib/general/', '@pkg/core/': 'src/special/' })
		expect(one('@pkg/core/Box.sol')?.resolvedFileName).toBe(resolve(root, 'src/special/Box.sol'))
	})

	it('does not recursively reapply a rule to its own replacement', () => {
		const { one } = project({ '@box/': 'lib/box/', 'lib/': 'src/' })
		expect(one('@box/Box.sol')?.resolvedFileName).toBe(resolve(root, 'lib/box/Box.sol'))
	})

	it('supports a remapping directly to one source file', () => {
		const { one } = project({ '@box': 'contracts/Box.sol' })
		expect(one('@box')?.resolvedFileName).toBe(resolve(root, 'contracts/Box.sol'))
	})

	it('keeps ordinary relative imports relative to a nested importer', () => {
		const { one } = project({ '@box/': 'contracts/' })
		expect(one('./Box.sol')?.resolvedFileName).toBe(box)
	})

	it('recovers only the failing item when a host sidecar probe fails', () => {
		const { fileExists, batch, error } = project()
		const failure = new Error('project refreshing')
		fileExists.mockImplementationOnce(() => {
			throw failure
		})
		const result = batch('./Other.sol', './Box.sol')
		expect(result[0].resolvedModule).toMatchObject(fallback)
		expect(result[1].resolvedModule?.resolvedFileName).toBe(box)
		expect(error).toHaveBeenCalledWith(failure)
	})

	it('retains missing slots in a legacy batch containing an executable sidecar', () => {
		const { files, old } = project({}, 'legacy')
		files.add(box + '.ts')
		expect(old('missing', './Box.sol', 'plain').map((value) => value?.resolvedFileName)).toEqual([
			undefined,
			box + '.ts',
			fallback.resolvedFileName,
		])
	})

	it('forwards legacy host resolution arguments without dropping the source', () => {
		const { legacy, old } = project({}, 'legacy')
		old('plain')
		expect(legacy).toHaveBeenCalledWith(['plain'], from, undefined, undefined, {}, source)
	})
})

describe('remapped source roots', () => {
	it('uses an explicit project root ahead of the editor current directory', () => {
		const { info } = project()
		const custom = resolve(root, 'nested')
		expect(
			solidityModuleResolver('node_modules/pkg/Box.sol', ts, info, from, { isRemapped: true, projectRoot: custom })
				?.resolvedFileName,
		).toBe(resolve(custom, 'node_modules/pkg/Box.sol'))
	})

	it('falls back to the importer directory for a host without a project directory', () => {
		const info = { project: {} } as unknown as ts.server.PluginCreateInfo
		expect(solidityModuleResolver('./Box.sol', ts, info, from, { isRemapped: true })?.resolvedFileName).toBe(box)
	})

	it('keeps absolute targets intact when a different project root is supplied', () => {
		const { info } = project()
		expect(
			solidityModuleResolver(box, ts, info, from, { isRemapped: true, projectRoot: resolve(root, 'inner') })
				?.resolvedFileName,
		).toBe(box)
	})
})
