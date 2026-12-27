import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { succeed } from 'effect/Effect'
import ts from 'typescript/lib/tsserverlibrary.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashText } from './hashText.js'
import { language } from './language.js'
import { SolFile } from './SolFile.js'

type Overlay = {
	exists(name: string): Promise<boolean>
	existsSync(name: string): boolean
	readFile(name: string, encoding: 'utf8'): Promise<string>
	readFileSync(name: string, encoding: 'utf8'): string
	stat(name: string): Promise<{ mtimeMs: number; size?: number }>
	statSync(name: string): { mtimeMs: number; size?: number }
}

const fake = vi.hoisted(() => ({
	load: vi.fn(),
	resolve: vi.fn(),
	cache: vi.fn(),
	bundler: vi.fn(),
}))
vi.mock('./loadProjectConfig.js', () => ({ loadProjectConfig: fake.load }))
vi.mock('@tevm/base-bundler', () => ({ bundler: fake.bundler }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: fake.cache }))
vi.mock('solc', () => ({ default: { version: 'fixture' } }))

const root = path.resolve('fixtures')
const fileName = path.join(root, 'editor', 'Draft.sol')
const uri = { path: '/editor/Draft.sol', fsPath: fileName }
const config = { cacheDir: '.test-cache', libs: [], remappings: {} }
const snapshot = ts.ScriptSnapshot.fromString
const source = 'contract Draft {}'
const code = 'export const Draft = 1'
const node = (name: string, offset: number) => ({
	nodeType: 'ContractDefinition',
	name,
	nameLocation: [offset, name.length, 0].join(':'),
})
const result = (nodes: unknown[], output = code, key = fileName) => ({
	code: output,
	asts: { [key]: { nodeType: 'SourceUnit', nodes } },
})
const open = (text = source, file = fileName) => new SolFile(file, snapshot(text))
const overlay = (index = 0) => fake.bundler.mock.calls[index]?.[2] as Overlay
const text = (file: SolFile) => file.snapshot.getText(0, file.snapshot.getLength())

beforeEach(() => {
	vi.resetAllMocks()
	vi.spyOn(console, 'error').mockImplementation(() => {})
	fake.load.mockReturnValue(succeed({ projectRoot: root, config }))
	fake.cache.mockReturnValue({ kind: 'fixture cache' })
	fake.bundler.mockReturnValue({ resolveTsModuleSync: fake.resolve })
	fake.resolve.mockReturnValue(result([node('Draft', 9)]))
})
afterEach(() => {
	vi.restoreAllMocks()
})

describe('contract navigation', () => {
	it('keeps generated code available without AST output', () => {
		fake.resolve.mockReturnValue({ code })
		const file = open()
		expect(text(file)).toBe(code)
		expect(file.mappings).toEqual([])
	})

	it('ignores declarations from an imported source with a matching name', () => {
		fake.resolve.mockReturnValue(result([node('Draft', 9)], code, path.join(root, 'Base.sol')))
		expect(open().mappings).toEqual([])
	})

	it('does not traverse an unexpected AST root', () => {
		fake.resolve.mockReturnValue({ code, asts: { [fileName]: { nodeType: 'Block', nodes: [node('Draft', 9)] } } })
		expect(open().mappings).toEqual([])
		expect(console.error).not.toHaveBeenCalled()
	})

	it('skips a function node even when its identifier is exported', () => {
		fake.resolve.mockReturnValue(result([{ ...node('Draft', 9), nodeType: 'FunctionDefinition' }]))
		expect(open().mappings).toEqual([])
	})

	it('a declaration without a name location cannot suppress a later valid mapping', () => {
		fake.resolve.mockReturnValue(result([{ nodeType: 'ContractDefinition', name: 'Other' }, node('Draft', 9)]))
		expect(open().mappings.map((m) => m.sourceOffsets)).toEqual([[9]])
	})

	it('discards stale source coordinates even when the generated name still matches', () => {
		expect(open('contract Other {}').mappings).toEqual([])
	})

	it('cannot navigate into the middle of a multibyte character', () => {
		fake.resolve.mockReturnValue(result([node('Draft', 1)]))
		expect(open('🌍Draft').mappings).toEqual([])
	})

	it('does not create navigation for unexported constants', () => {
		fake.resolve.mockReturnValue(result([node('Draft', 9)], 'const Draft = 1'))
		expect(open().mappings).toEqual([])
	})

	it('ignores export text embedded in generated prose', () => {
		fake.resolve.mockReturnValue(result([node('Draft', 9)], '// export const Draft = 1'))
		expect(open().mappings).toEqual([])
	})

	it('does not confuse a longer exported identifier with its prefix', () => {
		fake.resolve.mockReturnValue(result([node('Draft', 9)], 'export const DraftCopy = 1'))
		expect(open().mappings).toEqual([])
	})

	it('counts CRLF and astral code units in the generated document', () => {
		const prefix = '// 📚\r\n'
		fake.resolve.mockReturnValue(result([node('Draft', 9)], prefix + code))
		expect(open().mappings[0]?.generatedOffsets).toEqual([prefix.length + 'export const '.length])
	})

	it('maps the public alias and excludes its internal binding', () => {
		const generated = 'const $draft = 1\nexport { $draft as Draft }'
		fake.resolve.mockReturnValue(result([node('Draft', 9)], generated))
		expect(open().mappings[0]?.generatedOffsets).toEqual([generated.lastIndexOf('Draft')])
	})

	it('maps Solidity identifiers with dollar and underscore characters in full', () => {
		fake.resolve.mockReturnValue(result([node('$_X2', 9)], 'export const $_X2 = {}'))
		expect(open('contract $_X2 {}').mappings[0]).toMatchObject({ sourceOffsets: [9], lengths: [4] })
	})

	it('matches exported names independently of generation order', () => {
		const generated = 'export const B = 1\nexport const A = 2'
		const input = 'contract A {} contract B {}'
		fake.resolve.mockReturnValue(result([node('A', 9), node('B', input.indexOf('B'))], generated))
		expect(open(input).mappings.map((m) => m.generatedOffsets)).toEqual([
			[generated.indexOf('A')],
			[generated.indexOf('B')],
		])
	})

	it('uses the resolved entry path for a relative document identifier', () => {
		const relative = path.relative(process.cwd(), fileName)
		expect(open(source, relative).mappings).toHaveLength(1)
		expect(fake.resolve).toHaveBeenCalledWith(relative, root, true, false)
	})

	it('does not retain a previous mapping when recompilation emits no corresponding export', () => {
		const file = open()
		fake.resolve.mockReturnValue(result([node('Draft', 9)], 'export {}'))
		file.update(snapshot(source))
		expect(text(file)).toBe('export {}')
		expect(file.mappings).toEqual([])
	})
})

describe('open-document file access', () => {
	it('the cache and compiler receive the same editor overlay and project root', () => {
		open()
		expect(fake.cache).toHaveBeenCalledWith(config.cacheDir, overlay(), root)
		expect(fake.bundler).toHaveBeenCalledWith(
			config,
			console,
			overlay(),
			{ version: 'fixture' },
			fake.cache.mock.results[0]?.value,
		)
	})

	it('reports an unsaved entry as present through both access paths', async () => {
		open()
		expect(overlay().existsSync(fileName)).toBe(true)
		expect(await overlay().exists(fileName)).toBe(true)
	})

	it('serves project-relative reads from the active buffer', async () => {
		open()
		const relative = path.relative(root, fileName)
		expect(overlay().readFileSync(relative, 'utf8')).toBe(source)
		expect(await overlay().readFile(relative, 'utf8')).toBe(source)
	})

	it('recognizes cwd-relative aliases of the active file', async () => {
		open()
		const relative = path.relative(process.cwd(), fileName)
		expect(await overlay().readFile(relative, 'utf8')).toBe(source)
		expect(overlay().statSync(relative).mtimeMs).toBe(hashText(source))
	})

	it('the synthetic timestamp for an unsaved document reflects the exact editor text', async () => {
		const value = '// ☃\r\n' + source
		open(value)
		expect(overlay().statSync(fileName).mtimeMs).toBe(hashText(value))
		expect((await overlay().stat(fileName)).mtimeMs).toBe(hashText(value))
	})

	it('an empty editor buffer overrides an existing disk file', async () => {
		const existing = fileURLToPath(import.meta.url)
		open('', existing)
		expect(await overlay().readFile(existing, 'utf8')).toBe('')
		expect(overlay().readFileSync(existing, 'utf8')).toBe('')
	})

	it('the editor timestamp overrides disk time while retaining file size', async () => {
		const existing = fileURLToPath(import.meta.url)
		open(source, existing)
		const expected = { mtimeMs: hashText(source), size: statSync(existing).size }
		expect(overlay().statSync(existing)).toMatchObject(expected)
		expect(await overlay().stat(existing)).toMatchObject(expected)
	})

	it('dependency reads bypass the active buffer', async () => {
		open()
		const other = fileURLToPath(import.meta.url)
		const expected = readFileSync(other, 'utf8')
		expect(overlay().readFileSync(other, 'utf8')).toBe(expected)
		expect(await overlay().readFile(other, 'utf8')).toBe(expected)
	})

	it('dependency stats retain the real filesystem timestamp', async () => {
		open()
		const other = fileURLToPath(import.meta.url)
		expect(overlay().statSync(other).mtimeMs).toBe(statSync(other).mtimeMs)
		expect((await overlay().stat(other)).mtimeMs).toBe(statSync(other).mtimeMs)
	})

	it('a sibling with the same basename remains absent when missing', async () => {
		open()
		const other = path.join(root, 'elsewhere', 'Draft.sol')
		expect(overlay().existsSync(other)).toBe(false)
		expect(await overlay().exists(other)).toBe(false)
	})

	it('missing imports preserve disk errors instead of returning snapshot content', async () => {
		open()
		const missing = path.join(root, 'missing-import.sol')
		expect(() => overlay().readFileSync(missing, 'utf8')).toThrow()
		await expect(overlay().readFile(missing, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
	})

	it('missing dependency stats cannot use the active file fallback', async () => {
		open()
		const missing = path.join(root, 'missing-import.sol')
		expect(() => overlay().statSync(missing)).toThrow()
		await expect(overlay().stat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
	})

	it('an outstanding read keeps its own version after another edit', async () => {
		const file = open()
		const first = overlay()
		const pending = first.readFile(fileName, 'utf8')
		file.update(snapshot(source + ' '))
		expect(await pending).toBe(source)
		expect(first.readFileSync(fileName, 'utf8')).toBe(source)
		expect(overlay(1).readFileSync(fileName, 'utf8')).toBe(source + ' ')
	})

	it('undo restores the original cache timestamp', () => {
		const file = open()
		file.update(snapshot(source + ' '))
		file.update(snapshot(source))
		const mtimes = [0, 1, 2].map((i) => overlay(i).statSync(fileName).mtimeMs)
		expect(mtimes[0]).not.toBe(mtimes[1])
		expect(mtimes[0]).toBe(mtimes[2])
	})
})

describe('virtual document lifecycle', () => {
	it('reads the entire snapshot only once per compilation', () => {
		const getText = vi.fn((start: number, end: number) => source.slice(start, end))
		new SolFile(fileName, { getText, getLength: () => source.length, getChangeRange: () => undefined })
		expect(getText.mock.calls).toEqual([[0, source.length]])
	})

	it('exposes generated text slices using TypeScript offsets', () => {
		const file = open()
		expect(file.snapshot.getText(13, 18)).toBe('Draft')
		expect(file.snapshot.getLength()).toBe(code.length)
		expect(file.snapshot.getText(code.length, code.length)).toBe('')
	})

	it('an old snapshot stays readable and no incremental range is invented', () => {
		const file = open()
		const previous = file.snapshot
		fake.resolve.mockReturnValue({ code: 'export {}' })
		file.update(snapshot(''))
		expect(previous.getText(0, previous.getLength())).toBe(code)
		expect(file.snapshot.getChangeRange(previous)).toBeUndefined()
	})

	it('an initial compiler exception leaves a usable empty document', () => {
		const failure = new Error('not yet parsed')
		fake.resolve.mockImplementation(() => {
			throw failure
		})
		const file = open()
		expect(text(file)).toBe('')
		expect(file.mappings).toEqual([])
		expect(console.error).toHaveBeenCalledWith(expect.stringContaining(fileName), failure)
	})

	it('a failed snapshot read leaves the old view and avoids invoking the bundler', () => {
		const file = open()
		const previous = file.snapshot
		file.update({
			getLength: () => 5,
			getText: () => {
				throw new Error('closed')
			},
			getChangeRange: () => undefined,
		})
		expect(file.snapshot).toBe(previous)
		expect(file.mappings).toEqual([])
		expect(fake.resolve).toHaveBeenCalledTimes(1)
	})

	it('a cache initialization failure is recoverable on the next edit', () => {
		fake.cache.mockImplementationOnce(() => {
			throw new Error('cache unavailable')
		})
		const file = open()
		expect(text(file)).toBe('')
		file.update(snapshot(source))
		expect(text(file)).toBe(code)
		expect(file.mappings).toHaveLength(1)
	})

	it('each edit reloads project configuration before resolving the module', () => {
		const file = open()
		const nextRoot = path.dirname(fileName)
		fake.load.mockReturnValue(succeed({ projectRoot: nextRoot, config: { ...config, cacheDir: '.next' } }))
		file.update(snapshot(source))
		expect(fake.cache).toHaveBeenLastCalledWith('.next', overlay(1), nextRoot)
		expect(fake.resolve).toHaveBeenLastCalledWith(fileName, nextRoot, true, false)
	})

	it('updates the same Volar root without changing the script identity', () => {
		const file = open()
		const script = language.typescript?.getServiceScript(file)
		const updated = language.updateVirtualCode?.(uri, file, snapshot(source), {} as never)
		expect(updated).toBe(file)
		expect(script?.code).toBe(updated)
		expect(script?.extension).toBe('.ts')
		expect(script?.scriptKind).toBe(ts.ScriptKind.TS)
	})

	it('uses the supplied language id for an extensionless editor document', () => {
		const file = language.createVirtualCode?.(
			{ path: '/untitled', fsPath: fileName },
			'solidity',
			snapshot(source),
			{} as never,
		)
		expect(file?.fileName).toBe(fileName)
		expect(text(file!)).toBe(code)
	})

	it('uses a Solidity suffix even when an editor supplies plaintext', () => {
		const file = language.createVirtualCode?.(uri, 'plaintext', snapshot(source), {} as never)
		expect(file?.id).toBe('tevm-solidity')
		expect(file?.languageId).toBe('typescript')
	})

	it('does not compile a TypeScript declaration sidecar', () => {
		const sidecar = { path: '/Draft.sol.d.ts', fsPath: fileName }
		expect(language.createVirtualCode?.(sidecar, 'typescript', snapshot(source), {} as never)).toBeUndefined()
		expect(fake.load).not.toHaveBeenCalled()
	})
})
