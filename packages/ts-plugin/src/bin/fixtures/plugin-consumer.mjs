import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'

const opts = {
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	strict: true,
	types: [],
	noEmit: true,
}
const kind = process.argv[2]
const plugin =
	kind === 'esm' ? (await import('@tevm/ts-plugin')).default : createRequire(import.meta.url)('@tevm/ts-plugin')
const root = mkdtempSync(join(tmpdir(), 'tevm-host-'))
const entry = join(root, 'index.ts')
const box = join(root, 'Box.sol')
let service
try {
	writeFileSync(join(root, 'tevm.config.json'), '{}')
	writeFileSync(
		box,
		'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Box {function value() public pure returns(uint256){return 42;}}',
	)
	writeFileSync(entry, "import {Box} from './Box.sol'; export {Box}")
	const host = {
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		directoryExists: ts.sys.directoryExists,
		getScriptFileNames: () => [entry],
		getScriptVersion: () => '1',
		getCurrentDirectory: () => root,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		getCompilationSettings: () => opts,
		getScriptSnapshot: (path) => {
			const s = ts.sys.readFile(path)
			return s === undefined ? undefined : ts.ScriptSnapshot.fromString(s)
		},
		getScriptKind: () => ts.ScriptKind.TS,
	}
	service = plugin({ typescript: ts }).create({
		project: {
			...ts.sys,
			getCompilerOptions: () => opts,
			getCurrentDirectory: () => root,
			projectService: { logger: { info: (s) => console.error(s.slice(0, 175)) } },
		},
		languageServiceHost: host,
	})
	const diags = service.getSemanticDiagnostics(entry)
	if (diags.length)
		throw new Error(
			ts.formatDiagnostics(diags, {
				getCanonicalFileName: (path) => path,
				getCurrentDirectory: () => root,
				getNewLine: () => '\n',
			}),
		)
	console.log(service.getProgram()?.getSourceFile(box)?.text)
} finally {
	service?.dispose()
	rmSync(root, { recursive: true, force: true })
}
