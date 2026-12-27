import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { expect, it } from 'vitest'
import { tsPlugin } from '../tsPlugin.js'

it('refreshes a contract when only a Solidity file it imports changes', () => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-imported-version-'))
	const entry = join(root, 'index.ts')
	const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
	const writeBase = (body: string) => writeFileSync(join(root, 'Base.sol'), `${header}contract Base { ${body} }`)
	const first = 'function first() public pure returns (uint256) { return 1; }'
	const added = 'function added() public pure returns (uint256) { return 2; }'
	let baseVersion = 1
	const options: ts.CompilerOptions = {
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		strict: true,
		types: [],
		noEmit: true,
	}
	const host: ts.LanguageServiceHost = {
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		directoryExists: ts.sys.directoryExists,
		getScriptFileNames: () => [entry],
		getScriptVersion: (path) => (basename(path) === 'Base.sol' ? String(baseVersion) : '1'),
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
		writeBase('invalid syntax;')
		writeFileSync(join(root, 'Counter.sol'), `${header}import "./Base.sol";\ncontract Counter is Base {}`)
		writeFileSync(
			entry,
			"import { artifacts } from './Counter.sol'\nconst added: typeof artifacts.Counter.abi[number]['name'] = 'added'",
		)
		const create = () =>
			tsPlugin({ typescript: ts }).create({
				project: { getCurrentDirectory: () => root, projectService: { logger: { info: () => {} } } },
				languageServiceHost: host,
			} as unknown as ts.server.PluginCreateInfo)
		service = create()
		const declaration = () =>
			service
				?.getProgram()
				?.getSourceFiles()
				.find((file) => file.fileName.endsWith('Counter.sol'))?.text
		expect(declaration()).toBe('export {}')
		writeBase(first)
		baseVersion++
		expect(declaration()).toContain('function first()')
		expect(service.getSemanticDiagnostics(entry).map((d) => d.code)).toEqual([2322])
		// Recreate the service to exercise a warm compilation and a fresh version map.
		service.dispose()
		service = create()
		expect(service.getSemanticDiagnostics(entry).map((d) => d.code)).toEqual([2322])
		expect(declaration()).not.toContain('function added()')
		writeBase(`${first} ${added}`)
		baseVersion++
		expect(declaration()).toContain('function added()')
		expect(service.getSemanticDiagnostics(entry)).toEqual([])
	} finally {
		service?.dispose()
		rmSync(root, { force: true, recursive: true })
	}
}, 60000)
