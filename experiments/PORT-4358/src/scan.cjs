'use strict'

// Finds and rewrites Solidity import statements.
//
// `import` is a reserved word that is only legal at the top level of a source file, so nothing
// after the last whole-word `import` can contain one. The lexer therefore stops there. For a
// typical contract that means the header is lexed and the body is only searched for one word.

const QUOTE_DOUBLE = 34
const QUOTE_SINGLE = 39
const STAR = 42
const SLASH = 47
const SEMICOLON = 59
const BACKSLASH = 92
const OPEN_BRACE = 123
const CLOSE_BRACE = 125

const IDENTIFIER = new Uint8Array(128)
for (const char of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$') {
	IDENTIFIER[char.charCodeAt(0)] = 1
}

// charCodeAt past the end is NaN, and an out-of-range typed array read is undefined. Both are falsy.
const isIdentifier = (code) => code < 128 && IDENTIFIER[code] === 1

class SolidityImportError extends Error {
	constructor(message, offset) {
		super(`${message} at offset ${offset}`)
		this.name = 'SolidityImportError'
		this.offset = offset
	}
}

const lastImportKeyword = (code) => {
	let at = code.lastIndexOf('import')
	while (at !== -1) {
		if (!isIdentifier(code.charCodeAt(at + 6)) && !(at > 0 && isIdentifier(code.charCodeAt(at - 1)))) return at
		if (at === 0) return -1
		at = code.lastIndexOf('import', at - 1)
	}
	return -1
}

class Lexer {
	constructor(code) {
		this.code = code
		this.at = 0
		this.hasCarriageReturn = code.includes('\r')
	}

	// Moves past a comment starting at the cursor and reports whether there was one.
	comment() {
		const { code, at } = this
		if (code.charCodeAt(at) !== SLASH) return false
		const next = code.charCodeAt(at + 1)
		if (next === SLASH) {
			let end = code.indexOf('\n', at + 2)
			if (end === -1) end = code.length
			if (this.hasCarriageReturn) {
				// A lone carriage return also ends a line comment.
				const cr = code.indexOf('\r', at + 2)
				if (cr !== -1 && cr < end) end = cr
			}
			this.at = end
			return true
		}
		if (next === STAR) {
			const close = code.indexOf('*/', at + 2)
			if (close === -1) throw new SolidityImportError('Unterminated block comment', at)
			this.at = close + 2
			return true
		}
		return false
	}

	// Moves past a string literal starting at the cursor and returns its raw contents.
	string() {
		const { code } = this
		const start = this.at
		const quote = code.charCodeAt(start)
		for (let i = start + 1; i < code.length; i++) {
			const char = code.charCodeAt(i)
			if (char === quote) {
				this.at = i + 1
				return code.slice(start + 1, i)
			}
			if (char === BACKSLASH) {
				i++
				if (code.charCodeAt(i) === 13 && code.charCodeAt(i + 1) === 10) i++
			} else if (char === 10 || char === 13) {
				throw new SolidityImportError('Newline in string literal', i)
			}
		}
		throw new SolidityImportError('Unterminated string literal', start)
	}

	word() {
		const start = this.at
		while (isIdentifier(this.code.charCodeAt(this.at))) this.at++
		return this.code.slice(start, this.at)
	}

	// Moves to the next character that is neither whitespace nor part of a comment.
	significant() {
		for (;;) {
			const char = this.code.charCodeAt(this.at)
			if (char === 32 || char === 10 || char === 9 || char === 13) this.at++
			else if (!this.comment()) return char
		}
	}

	expectWord(expected) {
		this.significant()
		const start = this.at
		const word = this.word()
		// Identifiers cannot start with a digit.
		if (expected ? word !== expected : !/^[A-Za-z_$]/.test(word)) {
			throw new SolidityImportError(`Expected ${expected || 'an identifier'} in import`, start)
		}
		return word
	}

	// Parses an optional `as alias`.
	alias() {
		this.significant()
		const start = this.at
		if (this.word() === 'as') this.expectWord()
		else this.at = start
	}

	// Parses the rest of an import statement once the `import` keyword has been consumed.
	statement() {
		const { code } = this
		const first = this.significant()
		if (first === STAR) {
			this.at++
			this.expectWord('as')
			this.expectWord()
			this.expectWord('from')
		} else if (first === OPEN_BRACE) {
			this.at++
			for (;;) {
				this.expectWord()
				this.alias()
				const char = this.significant()
				this.at++
				if (char === CLOSE_BRACE) break
				if (char !== 44) throw new SolidityImportError('Expected , or } in import', this.at - 1)
			}
			this.expectWord('from')
		}
		const quote = this.significant()
		const start = this.at
		if (quote !== QUOTE_DOUBLE && quote !== QUOTE_SINGLE) {
			throw new SolidityImportError('Expected an import path', start)
		}
		const original = this.string()
		const end = this.at
		if (original === '') throw new SolidityImportError('Import path is empty', start)
		if (first !== STAR && first !== OPEN_BRACE) this.alias()
		if (this.significant() !== SEMICOLON) throw new SolidityImportError('Expected ; after import', this.at)
		this.at++
		return { original, path: decodePath(original, start), start, end, quote: code[start] }
	}
}

// Decodes a string to bytes and back to reject anything that is not valid UTF-8.
const utf8 = (bytes, offset) => {
	const text = bytes.toString('utf8')
	if (!Buffer.from(text, 'utf8').equals(bytes)) throw new SolidityImportError('Import path is not valid UTF-8', offset)
	return text
}

const SIMPLE_ESCAPES = { n: 10, r: 13, t: 9, "'": QUOTE_SINGLE, '"': QUOTE_DOUBLE, '\\': BACKSLASH }

const decodePath = (raw, offset) => {
	if (/[^\0-\x7f]/.test(raw)) throw new SolidityImportError('Import path has a non-ASCII character', offset)
	if (!raw.includes('\\')) return raw
	const bytes = []
	for (let i = 0; i < raw.length; i++) {
		if (raw[i] !== '\\') {
			bytes.push(raw.charCodeAt(i))
			continue
		}
		const kind = raw[++i]
		if (kind === '\n') continue
		if (kind === '\r' && raw[i + 1] === '\n') {
			i++
			continue
		}
		if (kind === 'x' || kind === 'u') {
			const length = kind === 'x' ? 2 : 4
			const digits = raw.slice(i + 1, i + 1 + length)
			if (digits.length !== length || !/^[\da-fA-F]+$/.test(digits)) {
				throw new SolidityImportError(`Invalid \\${kind} escape in import path`, offset)
			}
			const value = Number.parseInt(digits, 16)
			i += length
			if (kind === 'x' || value < 0x80) bytes.push(value)
			else if (value < 0x800) bytes.push(0xc0 | (value >> 6), 0x80 | (value & 0x3f))
			// A lone surrogate becomes a byte sequence that utf8() rejects.
			else bytes.push(0xe0 | (value >> 12), 0x80 | ((value >> 6) & 0x3f), 0x80 | (value & 0x3f))
		} else if (kind !== undefined && kind in SIMPLE_ESCAPES) {
			bytes.push(SIMPLE_ESCAPES[kind])
		} else {
			throw new SolidityImportError('Invalid escape in import path', offset)
		}
	}
	return utf8(Buffer.from(bytes), offset)
}

/**
 * Finds every import statement in source order.
 * @param {string} code Solidity source
 * @returns {{ original: string, path: string, start: number, end: number, quote: string }[]}
 * `original` is the text between the quotes, `path` is the decoded path, and `start`/`end` span the
 * whole literal including its quotes.
 */
const scanImports = (code) => {
	const last = lastImportKeyword(code)
	const imports = []
	if (last === -1) return imports
	const lexer = new Lexer(code)
	let depth = 0
	let atStatementStart = true
	while (lexer.at <= last) {
		const char = lexer.significant()
		if (lexer.at > last) break
		if (isIdentifier(char)) {
			const start = lexer.at
			if (lexer.word() !== 'import') {
				atStatementStart = false
				continue
			}
			if (depth !== 0 || !atStatementStart) {
				throw new SolidityImportError('Import is not at the top level of the file', start)
			}
			imports.push(lexer.statement())
			continue
		}
		if (char === QUOTE_DOUBLE || char === QUOTE_SINGLE) {
			lexer.string()
			atStatementStart = false
			continue
		}
		lexer.at++
		if (char === OPEN_BRACE) depth++
		else if (char === CLOSE_BRACE) depth--
		atStatementStart = depth === 0 && (char === SEMICOLON || char === CLOSE_BRACE)
	}
	return imports
}

// Encodes a resolved path so that it reads back as the same bytes inside a Solidity string literal.
const encodePath = (path, quote) => {
	if (/^[ !#-&(-[\]-~]*$/.test(path)) return path
	let encoded = ''
	for (const byte of Buffer.from(path, 'utf8')) {
		const char = String.fromCharCode(byte)
		if (char === '\\' || char === quote) encoded += `\\${char}`
		else if (byte >= 0x20 && byte <= 0x7e) encoded += char
		else encoded += `\\x${byte.toString(16).padStart(2, '0')}`
	}
	return encoded
}

/**
 * Replaces each import path with its resolved path and leaves every other character alone.
 * @param {string} code
 * @param {ReturnType<typeof scanImports>} imports
 * @param {readonly string[]} resolved one resolved path per import
 */
const rewriteImports = (code, imports, resolved) => {
	if (imports.length === 0) return code
	let output = ''
	let cursor = 0
	for (let i = 0; i < imports.length; i++) {
		const { start, end, quote } = imports[i]
		output += code.slice(cursor, start) + quote + encodePath(resolved[i], quote) + quote
		cursor = end
	}
	return output + code.slice(cursor)
}

module.exports = { SolidityImportError, rewriteImports, scanImports }
