import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import solc from 'solc'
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
