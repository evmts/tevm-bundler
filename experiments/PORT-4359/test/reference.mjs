// A second scanner, written against the Solidity grammar in plain JavaScript.
// It shares no code with core/scan.rs, so it can check the WebAssembly module on
// FreeBSD, where no Rust addon exists yet. bench/scan.mjs times one against the other.

const BODY = /[^"'/{}\x80-\xff]+/y
const WORD = /[A-Za-z0-9_$]+/y
const SPACE = /(?:[ \t\r\n\f]+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/y
const NAME = /[A-Za-z_$][A-Za-z0-9_$]*/y
const STRING = /"(?:[^"\\\r\n]|\\\r\n|\\[\s\S])*"|'(?:[^'\\\r\n]|\\\r\n|\\[\s\S])*'/y
const MULTILINE = /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/y

/**
 * Finds import path literals in a source whose UTF-16 units are its bytes.
 * @param {string} code - Source text decoded as latin1
 * @returns {number[] | undefined} Start and end offsets, or undefined for a malformed source
 */
export const scan = (code) => {
	const out = []
	let at = 0
	const take = (pattern) => {
		pattern.lastIndex = at
		const match = pattern.exec(code)
		if (match === null) throw new SyntaxError(`offset ${at}`)
		at = pattern.lastIndex
		return match[0]
	}
	const space = () => {
		take(SPACE)
		if (code.startsWith('/*', at)) throw new SyntaxError('unterminated comment')
		return code[at]
	}
	const expect = (text) => {
		space()
		if (take(/\d/.test(text) ? WORD : text.length > 1 ? NAME : /[\s\S]/y) !== text) throw new SyntaxError(text)
	}
	const name = () => {
		space()
		take(NAME)
	}
	const alias = () => {
		if (/[\w$]/.test(space() ?? '')) {
			expect('as')
			name()
		}
		return space()
	}
	const importDirective = () => {
		const form = space()
		if (form === '*') {
			at++
			expect('as')
			name()
		} else if (form === '{') {
			do {
				at++
				name()
			} while (alias() === ',')
			expect('}')
		}
		const plain = form === '"' || form === "'"
		if (!plain) expect('from')
		space()
		const start = at
		const literal = take(STRING)
		if (literal.length === 2 || /[\x80-\xff]/.test(literal)) throw new SyntaxError('import path')
		out.push(start, at)
		if (plain) alias()
		expect(';')
	}
	const pragma = () => {
		for (let next = space(); next !== ';'; next = space()) {
			if (next === undefined || next >= '\x80') throw new SyntaxError('pragma')
			if (next === '"' || next === "'") take(MULTILINE)
			else at++
		}
		at++
	}
	let depth = 0
	try {
		for (let next = space(); next !== undefined; next = space()) {
			if (next === '"' || next === "'") take(STRING)
			else if (next >= '\x80') throw new SyntaxError('character')
			else if (depth > 0 && !'{}/'.includes(next)) take(BODY)
			else if (/[\w$]/.test(next)) {
				const word = take(WORD)
				if (word === 'import') importDirective()
				else if (word === 'pragma') pragma()
			} else {
				at++
				if (next === '{') depth++
				else if (next === '}' && --depth < 0) throw new SyntaxError('brace')
			}
		}
	} catch (error) {
		if (error instanceof SyntaxError) return undefined
		throw error
	}
	return depth === 0 ? out : undefined
}
