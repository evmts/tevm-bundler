import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { findContractDefinitionFileNameFromTevmNode } from './findContractDefinitionFileNameFromTevmNode.js'
import { findNode } from './findNode.js'

function source(code: string, kind = ts.ScriptKind.TS) {
	return ts.createSourceFile('consumer.ts', code, ts.ScriptTarget.Latest, true, kind)
}

function target(code: string, files: string[] = ['Box.sol']) {
	const node = findNode(source(code), code.lastIndexOf('value') + 2)
	if (!node) throw new Error('expected a value expression')
	const getDefinitionAtPosition = vi.fn((_file: string, _offset: number) => files.map((fileName) => ({ fileName })))
	const service = { getDefinitionAtPosition } as unknown as ts.LanguageService
	const result = findContractDefinitionFileNameFromTevmNode(node, service, 'consumer.ts', ts)
	return { result, calls: getDefinitionAtPosition.mock.calls }
}

describe('contract navigation from parsed TypeScript', () => {
	it('requests the receiver start after leading comments and indentation', () => {
		const code = '// editor note\n  const y = Box.read().value()'
		expect(target(code).calls).toEqual([['consumer.ts', code.indexOf('Box')]])
	})

	it('uses the complete qualified receiver for namespace imports', () => {
		const code = 'const info = artifacts.Box.read().value()'
		expect(target(code).calls).toEqual([['consumer.ts', code.indexOf('artifacts')]])
	})

	it('handles call options before accessing a method', () => {
		expect(target('Box.write({ gas: 10n }).value(4)').result).toBe('Box.sol')
	})

	it('recognizes optional access on the method group', () => {
		expect(target('Box.read()?.value()').result).toBe('Box.sol')
	})

	it('navigates from a grouped method passed as a callback', () => {
		expect(target('items.map(Box.events().value)').result).toBe('Box.sol')
	})

	it('allows explicit type arguments on the method group', () => {
		expect(target('Box.read<Latest>().value()').result).toBe('Box.sol')
	})

	it('does not confuse an ordinary factory call with a contract group', () => {
		expect(target('createBox().value').calls).toEqual([])
	})

	it('requires a group invocation before selecting a member', () => {
		expect(target('Box.read.value()').calls).toEqual([])
	})

	it('ignores an unrelated method group', () => {
		expect(target('Box.inspect().value()').calls).toEqual([])
	})

	it('does not interpret a string literal as a call chain', () => {
		expect(target("const text = 'Box.read().value()'").calls).toEqual([])
	})

	it('uses the primary TypeScript definition before secondary matches', () => {
		expect(target('Box.read().value()', ['First.sol', 'Second.sol']).result).toBe('First.sol')
	})

	it('keeps navigation on an executable sidecar when it is the primary definition', () => {
		expect(target('Box.read().value()', ['Box.sol.ts', 'Box.sol']).result).toBeNull()
	})

	it('accepts a Solidity script as the receiver source', () => {
		expect(target('Deploy.write().value()', ['Deploy.s.sol']).result).toBe('Deploy.s.sol')
	})

	it('stops after an empty definition list', () => {
		expect(target('Box.read().value()', [])).toEqual({ result: null, calls: [['consumer.ts', 0]] })
	})
})

describe('editor cursor selection', () => {
	it('selects the imported name rather than its local alias', () => {
		const text = "import {Token as Main} from './Token.sol'"
		expect(findNode(source(text), text.indexOf('Token') + 1)?.getText()).toBe('Token')
	})

	it('selects the module literal for an import cursor', () => {
		const text = "import type {Box} from './Box.sol'"
		expect(findNode(source(text), text.indexOf('.sol'))?.getText()).toBe("'./Box.sol'")
	})

	it('distinguishes the type argument from the call receiver', () => {
		const text = 'Box.read<Latest>().value()'
		expect(findNode(source(text), text.indexOf('Latest') + 1)?.getText()).toBe('Latest')
	})

	it('preserves UTF-16 offsets after an astral character and CRLF', () => {
		const text = "const caption = '🌎'\r\nBox.read().value()"
		const at = text.indexOf('value')
		expect(findNode(source(text), at + 2)?.getStart()).toBe(at)
	})

	it('descends into JSX expression containers', () => {
		const text = '<span>{Box.read().value()}</span>'
		expect(findNode(source(text, ts.ScriptKind.TSX), text.indexOf('value') + 1)?.getText()).toBe('value')
	})

	it('returns no node past the end of a stale buffer', () => {
		const text = 'export {}'
		expect(findNode(source(text), text.length + 1)).toBeNull()
	})
})
