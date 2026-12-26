import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { expect, it } from 'vitest'
import { tsPlugin } from './tsPlugin.js'

it.each(['default', 'legacy', 'modern', 'dual'] as const)(
	'resolves actual imports on a %s language service host',
	(mode) => {
		const root = mkdtempSync(join(tmpdir(), 'tevm-resolver-'))
		const entry = join(root, 'index.ts')
		const dep = join(root, 'dep.ts')
		const options: ts.CompilerOptions = {
			module: ts.ModuleKind.NodeNext,
			moduleResolution: ts.ModuleResolutionKind.NodeNext,
			strict: true,
			types: [],
			noEmit: true,
		}
		const host: ts.LanguageServiceHost = {
			fileExists: ts.sys.fileExists,
			readFile: ts.sys.readFile,
			directoryExists: ts.sys.directoryExists,
			getScriptFileNames: () => [entry],
			getScriptVersion: () => '1',
			getCurrentDirectory: () => root,
			getDefaultLibFileName: ts.getDefaultLibFilePath,
			getCompilationSettings: () => options,
			getScriptKind: () => ts.ScriptKind.TS,
			getScriptSnapshot: (path) => {
				const text = ts.sys.readFile(path)
				return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
			},
		}
		let service: ts.LanguageService | undefined
		try {
			writeFileSync(join(root, 'tevm.config.json'), '{}')
			writeFileSync(dep, 'export const result = 42 as const')
			let source =
				"import { result } from './dep.js'\nconst x: 42 = result\n// @ts-expect-error literal type must be preserved\nconst bad: 0 = result"
			if (mode === 'legacy' || mode === 'modern') {
				source = source.replace('./dep.js', 'virtual')
				host.resolveModuleNames = (names) =>
					names.map((name) => (mode === 'legacy' && name === 'virtual' ? { resolvedFileName: dep } : undefined))
				if (mode === 'modern')
					host.resolveModuleNameLiterals = (names) =>
						names.map(() => ({ resolvedModule: { resolvedFileName: dep, extension: ts.Extension.Ts } }))
			}
			if (mode === 'dual') {
				const pkg = join(root, 'node_modules', 'dual')
				mkdirSync(pkg, { recursive: true })
				writeFileSync(
					join(pkg, 'package.json'),
					JSON.stringify({ name: 'dual', exports: { import: './import.d.mts', require: './require.d.cts' } }),
				)
				writeFileSync(join(pkg, 'import.d.mts'), 'export type Kind = "esm"')
				writeFileSync(join(pkg, 'require.d.cts'), 'export type Kind = "cjs"')
				source = [
					"import type { Kind as E } from 'dual' with { 'resolution-mode': 'import' }",
					"import type { Kind as C } from 'dual' with { 'resolution-mode': 'require' }",
					"const e: E = 'esm'",
					"const c: C = 'cjs'",
				].join('\n')
			}
			writeFileSync(entry, source)
			service = tsPlugin({ typescript: ts }).create({
				project: { getCurrentDirectory: () => root, projectService: { logger: { info: () => {} } } },
				languageServiceHost: host,
			} as unknown as ts.server.PluginCreateInfo)
			expect(
				service.getSemanticDiagnostics(entry).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
			).toEqual([])
		} finally {
			service?.dispose()
			rmSync(root, { force: true, recursive: true })
		}
	},
)
