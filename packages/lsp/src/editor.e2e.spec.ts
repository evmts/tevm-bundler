import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { language } from './language.js'
import type { SolFile } from './SolFile.js'

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const contract = (name: string, getter: string) => 'contract ' + name + ' { uint public ' + getter + '; }'
const snapshot = ts.ScriptSnapshot.fromString
let root: string

function write(name: string, text: string) {
	const fileName = path.join(root, name)
	mkdirSync(path.dirname(fileName), { recursive: true })
	writeFileSync(fileName, text)
	return fileName
}

function editor(fileName: string, initial: string) {
	const uri = { path: fileName, fsPath: fileName }
	const file = language.createVirtualCode?.(uri, 'solidity', snapshot(initial), {} as never)
	if (!file) throw new Error('No virtual Solidity document')
	const edit = (next: string) => {
		expect(language.updateVirtualCode?.(uri, file, snapshot(next), {} as never)).toBe(file)
	}
	return { file, edit }
}

function generated(file: SolFile) {
	const script = language.typescript?.getServiceScript(file)
	if (!script) throw new Error('Missing TypeScript service script')
	const view = script.code.snapshot
	return view.getText(0, view.getLength())
}

// Resolve the generated mapping using the TypeScript parser, independently
// of the compiler's export text formatting and the LSP's export matcher.
function declarations(file: SolFile, input: string) {
	const code = generated(file)
	const tree = ts.createSourceFile('view.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
	const exported = new Map<number, string>()
	for (const statement of tree.statements) {
		if (ts.isVariableStatement(statement) && statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
			for (const declaration of statement.declarationList.declarations) {
				exported.set(declaration.name.getStart(tree), declaration.name.getText(tree))
			}
		}
		if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
			for (const entry of statement.exportClause.elements)
				exported.set(entry.name.getStart(tree), entry.name.getText(tree))
		}
	}
	return file.mappings.map((mapping) => {
		const start = mapping.sourceOffsets[0]!
		const name = input.slice(start, start + mapping.lengths[0]!)
		expect(exported.get(mapping.generatedOffsets[0]!)).toBe(name)
		return name
	})
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), 'tevm-lsp-editor-')))
	for (const method of ['error', 'warn', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => {})
	write('tevm.config.json', '{}')
})

afterEach(() => {
	vi.restoreAllMocks()
	rmSync(root, { recursive: true, force: true })
})

describe('offline editor to Solidity to TypeScript', () => {
	it('an unsaved getter rename wins over a warm disk view and undo restores the original API', () => {
		const initial = header + contract('Account', 'balance')
		const fileName = write('src/Account.sol', initial)
		const { file, edit } = editor(fileName, initial)
		const old = generated(file)
		expect(old).toContain('balance')
		edit(initial.replace('balance', 'credits'))
		expect(generated(file)).toContain('credits')
		expect(generated(file)).not.toContain('balance')
		expect(readFileSync(fileName, 'utf8')).toBe(initial)
		edit(initial)
		expect(generated(file)).toBe(old)
	})

	it('adding and removing declarations updates both TypeScript exports and navigation', () => {
		const first = header + contract('First', 'left')
		const extra = contract('Second', 'right')
		const { file, edit } = editor(write('src/Many.sol', first), first)
		const pair = first + '\n' + extra
		edit(pair)
		expect(declarations(file, pair).sort()).toEqual(['First', 'Second'])
		edit(header + extra)
		expect(declarations(file, header + extra)).toEqual(['Second'])
		expect(generated(file)).not.toContain('export const First ')
	})

	it('recomputes declaration ranges after a CRLF edit with non-BMP characters', () => {
		const first = header + contract('RangeTest', 'value')
		const { file, edit } = editor(write('space here/RangeTest.sol', first), first)
		const next = ('// 🛠️ 中文 RangeTest\n' + first).replaceAll('\n', '\r\n')
		edit(next)
		expect(declarations(file, next)).toEqual(['RangeTest'])
		expect(file.mappings[0]?.sourceOffsets).toEqual([next.lastIndexOf('RangeTest')])
	})

	it('recovers from an incomplete new document and navigates a reserved export alias', () => {
		const { file, edit } = editor(path.join(root, 'Scratch.sol'), header + 'contract ')
		expect(generated(file)).toBe('')
		const valid = header + contract('class', 'current')
		edit(valid)
		expect(declarations(file, valid)).toEqual(['class'])
		expect(generated(file)).toContain('current')
	})

	it('unsaved imports read a remapped dependency without exposing its declaration as local', () => {
		write('tevm.config.json', JSON.stringify({ remappings: { '@model/': 'vendor/' } }))
		write('vendor/Base.sol', header + contract('Base', 'inheritedAmount'))
		const dependency = 'import { Base } from "@model/Base.sol";\n'
		const child = 'contract Child is Base { uint public localAmount; }\n'
		const input = header + dependency + child
		const { file, edit } = editor(path.join(root, 'Child.sol'), input)
		const code = generated(file)
		expect(code).toContain('inheritedAmount')
		expect(code).toContain('localAmount')
		expect(code).toContain('export const Child ')
		expect(code).not.toContain('export const Base ')
		expect(declarations(file, input)).not.toContain('Base')

		// The resolver expands import paths before solc computes byte offsets.
		// Put the import after Child so its name has the same offset in both texts.
		const reordered = header + child + dependency
		edit(reordered)
		expect(generated(file)).toContain('inheritedAmount')
		expect(declarations(file, reordered)).toEqual(['Child'])
		expect(file.mappings[0]?.sourceOffsets).toEqual([reordered.indexOf('Child')])
	})

	it('a nearer invalid config blocks the outer workspace until repaired', () => {
		const input = header + contract('Nested', 'configured')
		const filename = write('app/src/Nested.sol', input)
		write('app/tevm.config.json', '{"libs":42}')
		const { file, edit } = editor(filename, input)
		expect(generated(file)).toBe('')
		write('app/tevm.config.json', '{"libs":[]}')
		edit(input)
		expect(declarations(file, input)).toEqual(['Nested'])
	})

	it('same-named documents in sibling projects maintain independent APIs across edits', () => {
		const left = header + contract('Shared', 'leftValue')
		const right = header + contract('Shared', 'rightValue')
		write('a/tevm.config.json', '{}')
		write('b/tevm.config.json', '{}')
		const a = editor(write('a/Shared.sol', left), left)
		const b = editor(write('b/Shared.sol', right), right)
		a.edit(left.replace('leftValue', 'adjustedValue'))
		expect(generated(a.file)).toContain('adjustedValue')
		expect(generated(b.file)).toContain('rightValue')
		expect(generated(b.file)).not.toContain('adjustedValue')
		expect(declarations(b.file, right)).toEqual(['Shared'])
	})

	it('restores navigation after repeated invalid edits without leaking obsolete declarations', () => {
		const old = header + contract('BeforeEdit', 'originalValue')
		const { file, edit } = editor(write('Rename.sol', old), old)
		const compiled = generated(file)
		expect(compiled).toContain('originalValue')
		for (const fragment of ['contract ', 'contract AfterEdit { uint public']) {
			edit(header + fragment)
			expect(generated(file)).toBe(compiled)
			expect(file.mappings).toEqual([])
		}
		const next = header + contract('AfterEdit', 'renamedValue')
		edit(next)
		expect(declarations(file, next)).toEqual(['AfterEdit'])
		expect(generated(file)).not.toContain('originalValue')
	})
})
