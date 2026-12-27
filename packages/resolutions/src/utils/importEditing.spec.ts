import { runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { scanSolidityImports } from './scanSolidityImports.js'
import { updateImportPath, updateImportPaths } from './updateImportPath.js'

const paths = (source: string) => scanSolidityImports(source).map((found) => found.path)
const change = (original: string, updated: string) => ({ original, updated, absolute: updated })

describe('import token boundaries and incomplete editor buffers', () => {
	it('dollar and underscore identifiers are not keywords', () => {
		expect(paths('$import "a"; import$ "b"; _import "c"; import_ "d";')).toEqual([])
	})

	it('recognizes the case-sensitive keyword next to punctuation', () => {
		expect(paths('Import "ignored";import{X}from"ok";')).toEqual(['ok'])
	})

	it('does not join a keyword split by a comment', () => {
		expect(paths('im/**/port "bad"; import/**/"ok";')).toEqual(['ok'])
	})

	it('a semicolon ends a pathless statement before another literal', () => {
		expect(paths('import {X} from ; string constant s = "data"; import "ok";')).toEqual(['ok'])
	})

	it('an unfinished namespace clause at EOF does not invent a path', () => {
		expect(paths('import "first"; import * as math from')).toEqual(['first'])
	})

	it('an opening quote at EOF yields a zero-width editable range', () => {
		expect(scanSolidityImports('import "')).toEqual([{ path: '', start: 8, end: 8 }])
	})

	it('an unfinished path ends before the next physical line', () => {
		const source = 'import "./Draft\r\nimport "ready";'
		expect(scanSolidityImports(source)[0]).toEqual({ path: './Draft', start: 8, end: 15 })
		expect(paths(source)).toEqual(['./Draft', 'ready'])
	})

	it('an unfinished non-import literal releases scanning at the next line', () => {
		expect(paths('string s = "not finished\nimport "ok";')).toEqual(['ok'])
	})

	it('an unclosed block comment after a real import hides the remaining draft', () => {
		expect(paths('import "first"; /* note\nimport "incomplete";')).toEqual(['first'])
	})

	it('a block comment within a clause hides quotes, semicolons and newlines', () => {
		expect(paths('import { A /* "fake";\n */ as X, B } from "real";')).toEqual(['real'])
	})

	it('a line comment between from and the path does not end the clause', () => {
		expect(paths('import * as X from // "draft";\r\n"real";')).toEqual(['real'])
	})

	it('escaped newlines inside ordinary literals keep import-like content hidden', () => {
		expect(paths('string s = "continued\\\nimport \'fake\';"; import "real";')).toEqual(['real'])
	})

	it('an even run of backslashes lets a string close before the next import', () => {
		expect(paths('string s = "tail\\\\"; import "real";')).toEqual(['real'])
	})

	it('comment markers within a quoted import remain literal path data', () => {
		expect(paths('import "dir//name/*v*/A.sol";')).toEqual(['dir//name/*v*/A.sol'])
	})

	it('semicolons in a path cannot terminate the enclosing statement', () => {
		expect(paths('import "pkg;v2/A.sol" as Legacy;import "B.sol";')).toEqual(['pkg;v2/A.sol', 'B.sol'])
	})

	it('identical paths each have their own editable span', () => {
		const code = 'import "a";import "a";'
		expect(scanSolidityImports(code)).toEqual([
			{ path: 'a', start: 8, end: 9 },
			{ path: 'a', start: 19, end: 20 },
		])
	})

	it('offsets count UTF-16 units after an astral comment', () => {
		const prefix = '/* 🔧 */\r\nimport { A } from "'
		expect(scanSolidityImports(prefix + 'A.sol";')).toEqual([
			{ path: 'A.sol', start: prefix.length, end: prefix.length + 5 },
		])
	})
})

describe('source literal decoding', () => {
	it('decodes the supported control characters without splitting the source', () => {
		expect(paths('import "a\\tb\\nc\\r";')).toEqual(['a\tb\nc\r'])
	})

	it('joins multiple UTF-8 code points in a single run of byte escapes', () => {
		expect(paths('import "\\xf0\\x9f\\x98\\x80\\xc3\\xa9.sol";')).toEqual(['😀é.sol'])
	})

	it('does not recursively decode an escaped backslash produced by a Unicode escape', () => {
		expect(paths('import "\\u005cu0041.sol";')).toEqual(['\\u0041.sol'])
	})

	it('decodes encoded delimiters as data without consuming the next statement', () => {
		expect(paths('import "\\x22\\x3b\\x22"; import "next";')).toEqual(['";"', 'next'])
	})

	it('keeps an incomplete escape available for an editor correction', () => {
		expect(paths('import "./\\u00";')).toEqual(['./\\u00'])
	})

	it('an escaped slash pair followed by a continuation retains one literal slash', () => {
		const raw = '\\\\' + '\\\n'
		expect(paths('import "left' + raw + 'right";')).toEqual(['left\\right'])
	})

	it('continued paths keep their complete raw range', () => {
		const raw = 'one\\\ntwo\\\r\nthree'
		const source = 'import "' + raw + '";'
		const [found] = scanSolidityImports(source)
		expect(found?.path).toBe('onetwothree')
		expect(source.slice(found?.start, found?.end)).toBe(raw)
	})
})

describe('surgical import rewriting', () => {
	it('batch rewrites are simultaneous rather than cascading', () => {
		expect(runSync(updateImportPaths('import "a"; import "b";', [change('a', 'b'), change('b', 'c')]))).toBe(
			'import "b"; import "c";',
		)
	})

	it('can exchange names of two imports without leaving temporary sentinels', () => {
		expect(runSync(updateImportPaths('import "x" as A;import "y" as B;', [change('x', 'y'), change('y', 'x')]))).toBe(
			'import "y" as A;import "x" as B;',
		)
	})

	it('uses the graph update id even when it differs from the disk path', () => {
		const replacement = { original: './A.sol', absolute: '/disk/A.sol', updated: 'workspace/A.sol' }
		expect(runSync(updateImportPaths('import "./A.sol";', [replacement]))).toBe('import "workspace/A.sol";')
	})

	it('untouched escaped literals keep their original spelling between edits', () => {
		const code = 'import "first";import "\\x61";import "last";'
		expect(runSync(updateImportPaths(code, [change('last', 'z'), change('first', 'x')]))).toBe(
			'import "x";import "\\x61";import "z";',
		)
	})

	it('a decoded key updates both plain and escaped spellings in one pass', () => {
		expect(updateImportPath('import "\\x41"; import "A";', 'A', 'B')).toBe('import "B"; import "B";')
	})

	it('matches the entire specifier rather than a common filename prefix', () => {
		expect(updateImportPath('import "A.sol";import "A.sol.backup";', 'A.sol', 'B.sol')).toBe(
			'import "B.sol";import "A.sol.backup";',
		)
	})

	it('inserts a path in an empty quoted span without disturbing the alias', () => {
		expect(updateImportPath('import "" as Name;', '', 'new')).toBe('import "new" as Name;')
	})

	it('an empty replacement intentionally clears only the path', () => {
		expect(updateImportPath('import { X } from "old";', 'old', '')).toBe('import { X } from "";')
	})

	it('preserves the missing closing quote in an unfinished statement', () => {
		expect(updateImportPath('import "./Old', './Old', './New')).toBe('import "./New')
	})

	it('escapes control characters without adding physical source lines', () => {
		const updated = updateImportPath('import "x";\ncontract C {}', 'x', 'a\nb\tc\r')
		expect(updated).toBe('import "a\\u000ab\\u0009c\\u000d";\ncontract C {}')
	})

	it('uses a four-digit escape for a BMP character', () => {
		expect(updateImportPath('import "x";', 'x', 'é.sol')).toBe('import "\\u00e9.sol";')
	})

	it('uses UTF-8 byte escapes for supplementary characters in compiler input', () => {
		expect(updateImportPath('import "x";', 'x', '😀.sol')).toBe('import "\\xf0\\x9f\\x98\\x80.sol";')
	})

	it('retains the exact ordering of physical continuations of different kinds', () => {
		const raw = 'a\\\rb\\\r\nc\\\nd'
		expect(updateImportPath('import "' + raw + '";', 'abcd', 'new')).toBe('import "new\\\r\\\r\n\\\n";')
	})

	it('preserves identical path text inside the clause comment and alias', () => {
		const original = 'import { X as old } from /* old */ "old";'
		expect(updateImportPath(original, 'old', 'new')).toBe('import { X as old } from /* old */ "new";')
	})

	it('treats template-like dollars in replacement text as source characters', () => {
		expect(updateImportPath('import "x";', 'x', '$1/$&/$$')).toBe('import "$1/$&/$$";')
	})

	it('a trailing backslash in the new path cannot hide a later import', () => {
		expect(paths(updateImportPath('import "x";import "y";', 'x', 'path\\'))).toEqual(['path\\', 'y'])
	})

	it('leaves an opposite quote literal when changing a single-quoted path', () => {
		expect(updateImportPath("import 'x';", 'x', 'a"b')).toBe("import 'a\"b';")
	})
})
