/**
 * @typedef {object} ScannedImport
 * @property {string} path - The decoded Solidity import path
 * @property {number} start - Offset of the first path character in the source
 * @property {number} end - Offset just past the last path character in the source
 */

/** @param {string | undefined} char */
const isIdentifierChar = (char) => char !== undefined && /[A-Za-z0-9_$]/.test(char)

/**
 * Returns the offset just past a comment starting at `index`, or `index` if none starts there.
 * @param {string} code
 * @param {number} index
 * @returns {number}
 */
const skipComment = (code, index) => {
	if (code[index] !== '/') return index
	if (code[index + 1] === '/') {
		let end = index + 2
		while (end < code.length && code[end] !== '\n' && code[end] !== '\r') end++
		return end
	}
	if (code[index + 1] === '*') {
		const close = code.indexOf('*/', index + 2)
		return close === -1 ? code.length : close + 2
	}
	return index
}

/**
 * Scans the string literal opening at `index`.
 * Backslash escapes are honoured. An unterminated literal ends at the newline or end of input.
 * `closed` is reported because an unterminated literal can also end in an escaped quote.
 * @param {string} code
 * @param {number} index
 * @returns {{ end: number, closed: boolean }} `end` is just past the closing quote when `closed` is true
 */
const scanString = (code, index) => {
	const quote = code[index]
	let i = index + 1
	while (i < code.length) {
		const char = code[i]
		if (char === '\\') {
			i += code[i + 1] === '\r' && code[i + 2] === '\n' ? 3 : 2
			continue
		}
		if (char === quote) return { end: i + 1, closed: true }
		if (char === '\n' || char === '\r') return { end: i, closed: false }
		i++
	}
	return { end: code.length, closed: false }
}

/**
 * Returns the offset just past the string literal opening at `index`, as found by `scanString`.
 * @param {string} code
 * @param {number} index
 * @returns {number}
 */
const skipString = (code, index) => scanString(code, index).end

/** @param {string} raw */
const decodePath = (raw) => {
	if (!raw.includes('\\')) return raw
	// A continuation contributes no bytes, even between hex escapes. Skip escaped backslashes in pairs.
	const joined = raw.replace(/\\\\|\\(?:\r\n|[\r\n])/g, (sequence) => (sequence === '\\\\' ? sequence : ''))
	return joined.replace(/(?:\\x[\da-fA-F]{2})+|\\u[\da-fA-F]{4}|\\[rtn\\"']/g, (sequence) => {
		switch (sequence[1]) {
			case 'x':
				// Hex escapes denote bytes. A UTF-8 character can span multiple escapes.
				return Buffer.from(sequence.replaceAll('\\x', ''), 'hex').toString('utf8')
			case 'u':
				return String.fromCharCode(Number.parseInt(sequence.slice(2), 16))
			case 'n':
				return '\n'
			case 'r':
				return '\r'
			case 't':
				return '\t'
			default:
				return sequence.charAt(1)
		}
	})
}

/**
 * Parses the import statement whose `import` keyword ends at `index`.
 * The first string literal of the statement is the import path in every Solidity form:
 * `import "p";`, `import "p" as X;`, `import * as X from "p";` and `import {A} from "p";`.
 * Scanning resumes right after the path, so a missing `;` cannot swallow the next import.
 * @param {string} code
 * @param {number} index
 * @returns {{ found: ScannedImport | undefined, next: number }}
 */
const parseImportStatement = (code, index) => {
	let i = index
	while (i < code.length) {
		const afterComment = skipComment(code, i)
		if (afterComment !== i) {
			i = afterComment
			continue
		}
		const char = code[i]
		if (char === ';') return { found: undefined, next: i + 1 }
		if (char === '"' || char === "'") {
			const { end, closed } = scanString(code, i)
			const pathEnd = closed ? end - 1 : end
			return { found: { path: decodePath(code.slice(i + 1, pathEnd)), start: i + 1, end: pathEnd }, next: end }
		}
		i++
	}
	return { found: undefined, next: i }
}

/**
 * Finds every Solidity import statement with a single lexical pass.
 * Line comments, block comments and string literals are skipped, so text that merely
 * looks like an import inside them is ignored, and several imports may share a line.
 * @param {string} code - Solidity source code
 * @returns {ScannedImport[]} Imports in source order
 * @example
 * ```js
 * scanSolidityImports('pragma solidity ^0.8.0; import "./A.sol"; import {B} from "./B.sol";')
 * // [{ path: './A.sol', ... }, { path: './B.sol', ... }]
 * ```
 */
export const scanSolidityImports = (code) => {
	/** @type {ScannedImport[]} */
	const imports = []
	let i = 0
	while (i < code.length) {
		const afterComment = skipComment(code, i)
		if (afterComment !== i) {
			i = afterComment
			continue
		}
		const char = code[i]
		if (char === '"' || char === "'") {
			i = skipString(code, i)
			continue
		}
		if (isIdentifierChar(char)) {
			const start = i
			while (isIdentifierChar(code[i])) i++
			if (code.slice(start, i) === 'import') {
				const { found, next } = parseImportStatement(code, i)
				if (found) imports.push(found)
				i = next
			}
			continue
		}
		i++
	}
	return imports
}

export { skipComment, skipString }
