import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { expect, it } from 'vitest'
import { tsPlugin } from '../tsPlugin.js'

it('composes with an earlier plugin in tsserver while resolving Solidity, sidecars and JSON literals', () => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-project-'))
	const entry = join(root, 'index.ts')
	const box = join(root, 'Box.sol')
	const prior: ts.server.PluginModuleFactory = () => ({
		create: ({ languageService }) => ({
			...languageService,
			getSemanticDiagnostics: (file) => [
				...languageService.getSemanticDiagnostics(file),
				{
					file: undefined,
					start: undefined,
					length: undefined,
					category: ts.DiagnosticCategory.Warning,
					code: 99123,
					messageText: 'previous plugin',
				},
			],
		}),
	})
	const noop = () => {}
	const watcher = () => ({ close: noop })
	const projects = new ts.server.ProjectService({
		host: {
			...ts.sys,
			getCurrentDirectory: () => root,
			setImmediate,
			clearImmediate,
			setTimeout,
			clearTimeout,
			watchFile: watcher,
			watchDirectory: watcher,
			require: (_, name) => ({ module: name === 'previous' ? prior : tsPlugin, error: undefined }),
		},
		logger: {
			close: noop,
			hasLevel: () => false,
			loggingEnabled: () => false,
			perftrc: noop,
			info: noop,
			startGroup: noop,
			endGroup: noop,
			msg: noop,
			getLogFileName: () => undefined,
		},
		cancellationToken: { isCancellationRequested: () => false },
		useSingleInferredProject: false,
		useInferredProjectPerProjectRoot: false,
		session: undefined,
	})
	try {
		writeFileSync(join(root, 'tevm.config.json'), JSON.stringify({ jsonAsConst: '*.abi.json' }))
		writeFileSync(
			join(root, 'tsconfig.json'),
			JSON.stringify({
				compilerOptions: {
					module: 'esnext',
					moduleResolution: 'bundler',
					paths: { 'tevm/contract': ['./contract.d.ts'], '@tevm/contract': ['./contract.d.ts'] },
					resolveJsonModule: true,
					strict: true,
					types: [],
					plugins: [{ name: 'previous' }, { name: '@tevm/ts-plugin' }],
				},
				files: ['index.ts'],
			}),
		)
		writeFileSync(
			join(root, 'contract.d.ts'),
			'export type Contract<Name,Abi,C,D,E,F> = { name: Name; abi: Abi; read(): { value(): bigint } }',
		)
		writeFileSync(box, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Box {uint public value;}')
		writeFileSync(join(root, 'Coin.abi.json'), '{"coin":"Gold"}')
		writeFileSync(join(root, 'Coin.sol'), 'contract Coin {}')
		writeFileSync(join(root, 'Coin.sol.ts'), 'export const price = 5 as const')
		writeFileSync(join(root, 'Note.sol'), 'contract Note {}')
		writeFileSync(join(root, 'Note.sol.d.ts'), 'export declare const note: "exact"')
		writeFileSync(
			entry,
			[
				"import {Box} from './Box.sol'",
				'Box.read().value()',
				'const boxName: "Box" = Box.name',
				'// @ts-expect-error The Solidity binding must be typed',
				"const badName: 'Other' = Box.name",
				"import abi from './Coin.abi.json'",
				"const coin: 'Gold' = abi.coin",
				"import {price} from './Coin.sol'",
				'const value: 5 = price',
				"import {note} from './Note.sol'",
				"const text: 'exact' = note",
				'// @ts-expect-error ABI must retain its literal type',
				"const wrong: 'Other' = abi.coin",
			].join('\n'),
		)
		projects.openClientFile(entry)
		const service = projects.getDefaultProjectForFile(ts.server.toNormalizedPath(entry), true)?.getLanguageService()
		expect(service?.getSemanticDiagnostics(entry).map((d) => d.messageText)).toEqual(['previous plugin'])
		const position = (ts.sys.readFile(entry) ?? '').indexOf('.value()') + 2
		const definitions = service?.getDefinitionAtPosition(entry, position)
		expect(definitions?.find((definition) => definition.fileName === box)?.name).toBe('value')
		expect(service?.getProgram()?.getSourceFile(box)?.text).toContain('function value()')
	} finally {
		projects.closeClientFile(entry)
		rmSync(root, { force: true, recursive: true })
	}
}, 30000)
