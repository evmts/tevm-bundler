'use strict'

const SLASH = 47
const STAR = 42
const BACKSLASH = 92
const DOUBLE_QUOTE = 34
const SINGLE_QUOTE = 39
const SEMICOLON = 59
const LF = 10
const CR = 13

const WORD = new Uint8Array(128)
for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$') WORD[char.charCodeAt(0)] = 1

/** @param {number} c a UTF-16 unit, or NaN past the end */
const isWord = (c) => c < 128 && WORD[c] === 1

/**
 * Offset just past the comment that starts at `i`, or `i` itself when none does.
 * @param {string} code
 * @param {number} i
 */
function skipComment(code, i) {
	const next = code.charCodeAt(i + 1)
	if (next === SLASH) {
		let end = i + 2
		for (; end < code.length; end++) {
			const c = code.charCodeAt(end)
			if (c === LF || c === CR) break
		}
		return end
	}
	if (next === STAR) {
		const close = code.indexOf('*/', i + 2)
		return close === -1 ? code.length : close + 2
	}
	return i
}

/**
 * Offset of the closing quote of the literal that opens at `i`. An unterminated
 * literal ends at the line break or at the end of the source.
 * @param {string} code
 * @param {number} i
 */
function endOfString(code, i) {
	const quote = code.charCodeAt(i)
	let end = i + 1
	while (end < code.length) {
		const c = code.charCodeAt(end)
		if (c === quote || c === LF || c === CR) return end
		if (c === BACKSLASH) end += code.charCodeAt(end + 1) === CR && code.charCodeAt(end + 2) === LF ? 3 : 2
		else end++
	}
	return code.length
}

/**
 * @typedef {{ start: number, end: number }} ImportSpan Offsets of the path between its quotes
 */

/**
 * Finds the path literal of every Solidity import statement.
 *
 * No import can start after the last occurrence of the text `import`, so lexing
 * stops there. Real contracts import at the top, which leaves most of the file unread.
 * @param {string} code
 * @returns {ImportSpan[]}
 */
function scanImports(code) {
	/** @type {ImportSpan[]} */
	const spans = []
	const last = code.lastIndexOf('import')
	let i = 0
	while (i <= last) {
		const c = code.charCodeAt(i)
		if (c === SLASH) {
			const end = skipComment(code, i)
			i = end === i ? i + 1 : end
		} else if (c === DOUBLE_QUOTE || c === SINGLE_QUOTE) {
			i = endOfString(code, i) + 1
		} else if (isWord(c)) {
			const start = i
			do i++
			while (isWord(code.charCodeAt(i)))
			if (i - start === 6 && code.startsWith('import', start)) i = scanStatement(code, i, spans)
		} else {
			i++
		}
	}
	return spans
}

/**
 * The first string literal of an import statement is its path in every form:
 * `import "p"`, `import "p" as X`, `import * as X from "p"`, `import {A} from "p"`.
 * @param {string} code
 * @param {number} i offset just past the keyword
 * @param {ImportSpan[]} spans
 */
function scanStatement(code, i, spans) {
	while (i < code.length) {
		const c = code.charCodeAt(i)
		if (c === SEMICOLON) return i + 1
		if (c === DOUBLE_QUOTE || c === SINGLE_QUOTE) {
			const end = endOfString(code, i)
			spans.push({ start: i + 1, end })
			return end + 1
		}
		const next = c === SLASH ? skipComment(code, i) : i
		i = next === i ? i + 1 : next
	}
	return i
}

const ESCAPE = /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|(\r\n|[\s\S])|$)/g
/** @type {Record<string, string>} */
const SIMPLE = { n: '\n', r: '\r', t: '\t', '\\': '\\', "'": "'", '"': '"', '\n': '', '\r': '', '\r\n': '' }

/**
 * Decodes the text between the quotes of a Solidity string literal.
 * `\x` escapes are bytes, so one character can span several of them.
 * @param {string} raw
 */
function decodeLiteral(raw) {
	if (!raw.includes('\\')) return raw
	/** @type {Buffer[]} */
	const bytes = []
	let cursor = 0
	for (const match of raw.matchAll(ESCAPE)) {
		const [text, hex, unicode, simple] = match
		bytes.push(Buffer.from(raw.slice(cursor, match.index)))
		if (hex) bytes.push(Buffer.from(hex, 'hex'))
		else if (unicode) bytes.push(Buffer.from(String.fromCharCode(Number.parseInt(unicode, 16))))
		else if (simple !== undefined && Object.hasOwn(SIMPLE, simple)) bytes.push(Buffer.from(SIMPLE[simple]))
		else throw new Error(`Invalid escape ${JSON.stringify(text)} in import path`)
		cursor = match.index + text.length
	}
	bytes.push(Buffer.from(raw.slice(cursor)))
	return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(bytes))
}

/**
 * Encodes a path as the inside of a Solidity string literal.
 * @param {string} path
 * @param {string} quote
 */
function encodeLiteral(path, quote) {
	if (/^[\x20-\x7e]*$/.test(path) && !path.includes('\\') && !path.includes(quote)) return path
	let out = ''
	for (const byte of Buffer.from(path)) {
		const char = String.fromCharCode(byte)
		if (char === '\\' || char === quote) out += `\\${char}`
		else if (byte >= 0x20 && byte <= 0x7e) out += char
		else out += `\\x${byte.toString(16).padStart(2, '0')}`
	}
	return out
}

/**
 * Replaces the path at `spans[i]` with `paths[i]`.
 * @param {string} code
 * @param {ImportSpan[]} spans
 * @param {string[]} paths
 */
function rewriteImports(code, spans, paths) {
	let out = ''
	let cursor = 0
	spans.forEach(({ start, end }, i) => {
		out += code.slice(cursor, start) + encodeLiteral(paths[i], code[start - 1])
		cursor = end
	})
	return out + code.slice(cursor)
}

module.exports = { scanImports, decodeLiteral, rewriteImports }
