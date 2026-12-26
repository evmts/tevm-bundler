import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { expect, it } from 'vitest'
import { tsPlugin } from './tsPlugin.js'

it.each([
	['tevm.config.json', { jsonAsConst: '**/*.abi.json' }],
	[
		'tsconfig.json',
		{ compilerOptions: { plugins: [{ name: '@tevm/ts-plugin', jsonAsConst: ['**/other.json', '*.abi.json'] }] } },
	],
] as const)('keeps ABI literals and ordinary JSON imports distinct with %s', (name, config) => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-abi-'))
	const entry = join(root, 'index.ts')
	const abi = join(root, 'Token.abi.json')
	const ordinary = join(root, 'plain.json')
	const options: ts.CompilerOptions = {
		strict: true,
		resolveJsonModule: true,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		types: [],
		noEmit: true,
	}
	const host: ts.LanguageServiceHost = {
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		directoryExists: ts.sys.directoryExists,
		useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
		getScriptFileNames: () => [entry],
		getScriptVersion: () => '1',
		getCurrentDirectory: () => root,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		getCompilationSettings: () => options,
		getScriptSnapshot: (path) => {
			const text = ts.sys.readFile(path)
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
		},
		getScriptKind: (path) => (path.endsWith('.json') ? ts.ScriptKind.JSON : ts.ScriptKind.TS),
		resolveModuleNameLiterals: (names, from) =>
			names.map(({ text }) => ts.resolveModuleName(text, from, options, ts.sys)),
	}
	let service: ts.LanguageService | undefined
	try {
		writeFileSync(join(root, name), JSON.stringify(config))
		for (const file of [abi, ordinary]) writeFileSync(file, JSON.stringify([{ name: 'Transfer' }]))
		writeFileSync(
			entry,
			[
				"import abi from './Token.abi.json'",
				"import plain from './plain.json'",
				"const eventName: 'Transfer' = abi[0].name",
				'// @ts-expect-error the literal must not be any',
				"const wrong: 'Approval' = abi[0].name",
				'// @ts-expect-error unmatched JSON still widens',
				"const widened: 'Transfer' = plain[0].name",
			].join('\n'),
		)
		service = tsPlugin({ typescript: ts }).create({
			project: { getCurrentDirectory: () => root, projectService: { logger: { info: () => {} } } },
			languageServiceHost: host,
		} as unknown as ts.server.PluginCreateInfo)
		const diagnostics = [...service.getSemanticDiagnostics(entry), ...service.getSyntacticDiagnostics(abi)]
		expect(diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([])
	} finally {
		service?.dispose()
		rmSync(root, { force: true, recursive: true })
	}
})
