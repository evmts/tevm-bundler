import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import solc from 'solc'
import type { Node } from 'solidity-ast/node.js'
import type { SolcInput } from 'solidity-ast/solc.js'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it } from 'vitest'
import { convertSolcAstToTsDefinitionInfo } from './convertSolcAstToTsDefinitionInfo.js'

describe('solc byte offsets to TypeScript definition spans', () => {
	it.each([
		['ASCII', 'plain', 'plain', '\n'],
		['accented prefix', 'éà', 'plain', '\n'],
		['CJK body', 'plain', '漢字', '\n'],
		['astral prefix and body', '🌐', '🪐', '\r\n'],
		['combining marks', 'e\u0301', 'e\u0301', '\n'],
		['mixed newlines', '🎸\r\n// 終', '☕', '\n'],
	])('selects the precise function with %s', (_, before, inside, newline) => {
		const dir = mkdtempSync(join(tmpdir(), 'tevm-spans-'))
		try {
			const file = join(dir, 'Box.sol')
			const body = `function answer() external pure returns (uint256) { /* ${inside} */ return 42; }`
			const prefix = `// ${before}${newline}pragma solidity ^0.8.20; contract Box {${newline}`
			const content = `${prefix}${body}${newline}} // 終`
			writeFileSync(file, content)
			const input = { sources: { [file]: { content } } }
			const output = JSON.parse(
				solc.compile(
					JSON.stringify({
						...input,
						language: 'Solidity',
						settings: { outputSelection: { '*': { '': ['ast'] } } },
					}),
				),
			)
			const node = output.sources[file].ast.nodes[1].nodes[0]
			const { textSpan, name } = convertSolcAstToTsDefinitionInfo(node, file, 'Box', input, ts)
			expect(name).toBe('answer')
			expect(textSpan).toEqual({ start: prefix.length, length: body.length })
			expect(content.slice(textSpan.start, textSpan.start + textSpan.length)).toBe(body)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})

const convert = (original: string, compiled: string, text: string, node: object) => {
	const root = mkdtempSync(join(tmpdir(), 'tevm-definition-'))
	const file = join(root, 'A.sol')
	try {
		writeFileSync(file, original)
		const src = `${compiled.lastIndexOf(text)}:${text.length}:0`
		return convertSolcAstToTsDefinitionInfo(
			{ ...node, src } as unknown as Node,
			file,
			'A',
			{ sources: { [file]: { content: compiled } } } as unknown as SolcInput,
			ts,
		)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}

const fn = 'function f() public {}'
const contracts = `contract A { ${fn} } contract C { ${fn} }`

it.each([
	['after', `${contracts} import "./B.sol";`],
	['before', `import "./B.sol"; ${contracts}`],
	['on both sides of', `import "./B.sol"; ${contracts} import "./D.sol";`],
])('keeps the original span with rewritten imports %s the definition', (_position, original) => {
	const compiled = original.replaceAll('"./', '"/a/much/longer/absolute/project/path/')
	const info = convert(original, compiled, fn, { nodeType: 'FunctionDefinition', name: 'f' })
	expect(info.textSpan).toEqual({ start: original.lastIndexOf(fn), length: fn.length })
})

it('names event definitions', () => {
	const event = 'event Transfer();'
	const source = `contract A { ${event} }`
	const info = convert(source, source, event, { nodeType: 'EventDefinition', name: 'Transfer' })
	expect(info.name).toBe('Transfer')
})
