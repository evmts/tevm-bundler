import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { afterEach, describe, expect, it } from 'vitest'
import { tsPlugin } from './tsPlugin.js'

const dispose: Array<() => void> = []
afterEach(() => {
	for (const close of dispose.splice(0)) close()
})

function editor(source: string, documents: Record<string, string> = {}) {
	const root = mkdtempSync(join(tmpdir(), 'tevm-editor-consumer-'))
	const entry = join(root, 'main.ts')
	const buffers = new Map<string, string>()
	const revisions = new Map<string, number>()
	let service: ts.LanguageService | undefined
	dispose.push(() => {
		service?.dispose()
		rmSync(root, { force: true, recursive: true })
	})
	writeFileSync(join(root, 'tevm.config.json'), JSON.stringify({ jsonAsConst: ['*.abi.json'] }))
	writeFileSync(entry, source)
	for (const [name, content] of Object.entries(documents)) writeFileSync(join(root, name), content)
	const options: ts.CompilerOptions = {
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		strict: true,
		resolveJsonModule: true,
		noEmit: true,
		types: [],
		lib: ['lib.es5.d.ts'],
	}
	const host: ts.LanguageServiceHost = {
		fileExists: ts.sys.fileExists,
		readFile: ts.sys.readFile,
		directoryExists: ts.sys.directoryExists,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		getCurrentDirectory: () => root,
		getCompilationSettings: () => options,
		getScriptFileNames: () => [entry],
		getScriptVersion: (name) => String(revisions.get(name) ?? 0),
		getScriptKind: (name) => (name.endsWith('.json') ? ts.ScriptKind.JSON : ts.ScriptKind.TS),
		getScriptSnapshot: (name) => {
			const text = buffers.get(name) ?? ts.sys.readFile(name)
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
		},
	}
	service = tsPlugin({ typescript: ts }).create({
		project: { getCurrentDirectory: () => root, projectService: { logger: { info: () => {} } } },
		languageServiceHost: host,
	} as unknown as ts.server.PluginCreateInfo)
	const client = service
	const diagnostics = () => client.getSemanticDiagnostics(entry).map((d) => d.code)
	const edit = (name: string, content: string) => {
		const path = join(root, name)
		buffers.set(path, content)
		revisions.set(path, (revisions.get(path) ?? 0) + 1)
	}
	const info = (word: string) =>
		ts.displayPartsToString(client.getQuickInfoAtPosition(entry, source.lastIndexOf(word) + 1)?.displayParts)
	const definitions = (word: string) => client.getDefinitionAtPosition(entry, source.lastIndexOf(word) + 1)
	const completions = () => client.getCompletionsAtPosition(entry, source.length, {})?.entries.map((item) => item.name)
	return { diagnostics, edit, info, definitions, completions, root }
}

const abi = 'Box.abi.json'
const data = { [abi]: '[{"name":"Transfer","inputs":[{"name":"amount","type":"uint256"}]}]' }
const load = "import abi from './Box.abi.json'\n"
const sidecar = "import { Box } from './Box.sol'\n"
const files = {
	'Box.sol': 'contract Box {}',
	'Box.sol.d.ts': "export declare const Box: { readonly kind: 'declaration' }",
	'Box.sol.ts': "export const Box = {kind: 'runtime', value: 42} as const",
}

describe('plugin consumers in a live TypeScript language service', () => {
	it('offers completion entries for nested ABI fields', () => {
		const { completions } = editor(load + 'abi[0].inputs[0].', data)
		expect(completions()).toEqual(expect.arrayContaining(['name', 'type']))
	})

	it('shows the literal field type on hover', () => {
		const { info } = editor(load + 'const label = abi[0].name', data)
		expect(info('label')).toContain('"Transfer"')
	})

	it('prevents mutations to a nested ABI parameter', () => {
		const { diagnostics } = editor(load + "abi[0].inputs[0].name = 'amount'", data)
		expect(diagnostics()).toEqual([2540])
	})

	it('reports tuple indexing outside the available ABI entries', () => {
		const { diagnostics } = editor(load + 'const absent = abi[1]', data)
		expect(diagnostics()).toEqual([2493])
	})

	it('keeps distinct types for different tuple positions', () => {
		const { diagnostics } = editor(load + "const names: ['A','B'] = [abi[0].name,abi[1].name]", {
			[abi]: '[{"name":"A"},{"name":"B"}]',
		})
		expect(diagnostics()).toEqual([])
	})

	it('clears an incompatible literal diagnostic on an unsaved JSON edit', () => {
		const { diagnostics, edit } = editor(load + "const name: 'Mint' = abi[0].name", data)
		expect(diagnostics()).toEqual([2322])
		edit(abi, '[{"name":"Mint"}]')
		expect(diagnostics()).toEqual([])
	})

	it('updates completion fields after replacing the buffer', () => {
		const { completions, edit } = editor(load + 'abi[0].', data)
		expect(completions()).toContain('inputs')
		edit(abi, '[{"outputs":[]}]')
		expect(completions()).toContain('outputs')
		expect(completions()).not.toContain('inputs')
	})

	it('allows ordinary JSON objects to remain mutable', () => {
		const { diagnostics } = editor("import config from './config.json'\nconfig.name = 'Other'", {
			'config.json': '{"name":"Box"}',
		})
		expect(diagnostics()).toEqual([])
	})

	it('follows a property definition into the executable sidecar', () => {
		const { definitions, root } = editor(sidecar + 'Box.value', files)
		expect(definitions('value')?.map((d) => d.fileName)).toEqual([join(root, 'Box.sol.ts')])
	})

	it('offers only declaration members when no executable sidecar exists', () => {
		const { completions } = editor(sidecar + 'Box.', { 'Box.sol.d.ts': files['Box.sol.d.ts'] })
		expect(completions()).toEqual(['kind'])
	})

	it('refreshes consumer diagnostics after editing the executable sidecar', () => {
		const { diagnostics, edit } = editor(sidecar + 'const answer: 42 = Box.value', files)
		expect(diagnostics()).toEqual([])
		edit('Box.sol.ts', 'export const Box = {value: 43} as const')
		expect(diagnostics()).toEqual([2322])
	})

	it('preserves literal types through a re-export barrel', () => {
		const { diagnostics } = editor("import { Box } from './barrel'\nconst kind: 'runtime' = Box.kind", {
			...files,
			'barrel.ts': "export { Box } from './Box.sol'",
		})
		expect(diagnostics()).toEqual([])
	})

	it('resolves a dynamic import of a type-only sidecar', () => {
		const { diagnostics } = editor("type Key = import('./Box.sol').Key\nconst key: Key = 'bad'", {
			'Box.sol.d.ts': "export type Key = 'ok'",
		})
		expect(diagnostics()).toEqual([2322])
	})

	it('retains unrelated diagnostics alongside valid sidecar and ABI imports', () => {
		const { diagnostics } = editor(
			sidecar + load + "const pair: [42,'Transfer'] = [Box.value, abi[0].name]\nmissingFunction()",
			{ ...files, ...data },
		)
		expect(diagnostics()).toEqual([2304])
	})
})
