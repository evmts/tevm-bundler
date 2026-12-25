/**
 * Solidity tokenizer. Tokens live in parallel arrays so a large file costs a few flat
 * allocations instead of one object per token.
 *
 * NatSpec comments are kept per token, because solc attaches the last documentation
 * comment that precedes a declaration.
 */

export const EOF = 0
export const IDENT = 1
export const NUMBER = 2
export const STRING = 3
export const PUNCT = 4

/** Raised when the source uses something the front end does not model. The caller falls back to solc. */
export class Unsupported extends Error {
	/**
	 * @param {string} reason
	 * @param {string} [file]
	 * @param {number} [position]
	 */
	constructor(reason, file, position) {
		super(file === undefined ? reason : `${file}:${position ?? 0}: ${reason}`)
		this.name = 'Unsupported'
		this.reason = reason
	}
}

const TAB = 9
const LF = 10
const CR = 13
const SPACE = 32
const SLASH = 47
const STAR = 42
const BACKSLASH = 92

/** Longest first, so that `>>>=` is not read as `>>`. */
const PUNCTUATORS = [
	'>>>=',
	'<<=',
	'>>=',
	'>>>',
	'**',
	'=>',
	'->',
	'==',
	'!=',
	'<=',
	'>=',
	'&&',
	'||',
	'++',
	'--',
	'+=',
	'-=',
	'*=',
	'/=',
	'%=',
	'|=',
	'&=',
	'^=',
	'<<',
	'>>',
	':=',
]
/** @type {Map<number, string[]>} */
const PUNCTUATORS_BY_FIRST = new Map()
for (const text of PUNCTUATORS) {
	const first = text.charCodeAt(0)
	PUNCTUATORS_BY_FIRST.set(first, [...(PUNCTUATORS_BY_FIRST.get(first) ?? []), text])
}

/** Character classes for the ASCII range: 1 identifier start, 2 digit, 3 whitespace, 4 single punctuation. */
const CLASS = new Uint8Array(128)
for (let c = 0; c < 128; c++) {
	const char = String.fromCharCode(c)
	if (/[A-Za-z_$]/.test(char)) CLASS[c] = 1
	else if (/[0-9]/.test(char)) CLASS[c] = 2
	else if (/[ \t\r\n]/.test(char)) CLASS[c] = 3
	else if (/[-!%&()*+,./:;<=>?[\]^{|}~]/.test(char)) CLASS[c] = 4
}
const SINGLE = Array.from({ length: 128 }, (_, c) => String.fromCharCode(c))

/** @param {number} c */
const isIdentifierPart = (c) => c < 128 && (CLASS[c] === 1 || CLASS[c] === 2)
/** @param {number} c */
const isBlank = (c) => c === SPACE || c === TAB
/** @param {number} c */
const isSpace = (c) => c < 128 && CLASS[c] === 3

/** @param {string} code @param {number} from @param {number} limit */
const lineEnd = (code, from, limit) => {
	let end = from
	while (end < limit && code.charCodeAt(end) !== LF && code.charCodeAt(end) !== CR) end++
	return end
}
/** Characters that end a line comment in solc but not in most editors. */
const RARE_LINE_BREAK = /[\v\f\u0085\u2028\u2029]/

/**
 * Text of a run of `///` lines, normalized the way solc's scanner does it.
 * @param {string} code
 * @param {number} start index just after the first `///`
 * @returns {{ text: string, end: number }}
 */
const readLineDoc = (code, start) => {
	let text = ''
	let i = start
	while (isBlank(code.charCodeAt(i))) i++
	for (;;) {
		const end = lineEnd(code, i, code.length)
		text += code.slice(i, end)
		let next = end
		if (code.charCodeAt(next) === CR && code.charCodeAt(next + 1) === LF) next++
		next++
		while (isBlank(code.charCodeAt(next))) next++
		// A blank line ends the run.
		if (!code.startsWith('///', next) || code.charCodeAt(next + 3) === SLASH) return { text, end }
		i = next + 3
		const first = code.charCodeAt(i)
		// solc keeps no newline for an empty `///` line.
		if (first !== LF && first !== CR) text += '\n'
	}
}

/**
 * Text of a block documentation comment, normalized the way solc's scanner does it.
 * @param {string} code
 * @param {number} start index just after the opening delimiter
 * @param {number} close index of the closing delimiter
 */
const readBlockDoc = (code, start, close) => {
	let text = ''
	let i = start
	while (i < close && isBlank(code.charCodeAt(i))) i++
	while (i < close) {
		const c = code.charCodeAt(i)
		if (c !== LF && c !== CR) {
			const end = lineEnd(code, i, close)
			text += code.slice(i, end)
			i = end
			continue
		}
		while (i < close && isSpace(code.charCodeAt(i))) i++
		if (i >= close) break
		if (code.charCodeAt(i) === STAR) {
			// solc keeps a leading `**` and joins it to the previous line.
			if (code.charCodeAt(i + 1) === STAR) {
				const end = lineEnd(code, i, close)
				text += code.slice(i, end)
				i = end
				continue
			}
			i++
			// A line with nothing after its `*` leaves no trace.
			if (code.charCodeAt(i) === LF || code.charCodeAt(i) === CR) continue
		}
		if (text !== '') text += '\n'
	}
	return text
}

/**
 * @typedef {object} Tokens
 * @property {string} code
 * @property {string} file
 * @property {Uint8Array} kinds
 * @property {string[]} texts identifier, punctuator or number text, and decoded or raw string text
 * @property {Int32Array} starts
 * @property {Int32Array} ends
 * @property {Map<number, string>} docs NatSpec text by index of the token that follows it
 * @property {number} count
 */

/**
 * @param {string} code
 * @param {string} file
 * @returns {Tokens}
 */
export const tokenize = (code, file) => {
	let capacity = Math.max(64, code.length >> 2)
	let kinds = new Uint8Array(capacity)
	let starts = new Int32Array(capacity)
	let ends = new Int32Array(capacity)
	/** @type {string[]} */
	const texts = []
	/** @type {Map<number, string>} */
	const docs = new Map()
	let count = 0
	const { length } = code

	/** @param {number} kind @param {number} start @param {number} end @param {string} text */
	const push = (kind, start, end, text) => {
		if (count === capacity) {
			capacity *= 2
			const [k, s, e] = [new Uint8Array(capacity), new Int32Array(capacity), new Int32Array(capacity)]
			k.set(kinds)
			s.set(starts)
			e.set(ends)
			;[kinds, starts, ends] = [k, s, e]
		}
		kinds[count] = kind
		starts[count] = start
		ends[count] = end
		texts.push(text)
		count++
	}

	let i = code.charCodeAt(0) === 0xfeff ? 1 : 0
	while (i < length) {
		const c = code.charCodeAt(i)
		if (c >= 128) throw new Unsupported('non-ASCII character outside a comment or string', file, i)
		const kind = CLASS[c]
		if (kind === 3) {
			i++
			continue
		}
		if (kind === 1) {
			let end = i + 1
			while (isIdentifierPart(code.charCodeAt(end))) end++
			const quote = code[end]
			const text = code.slice(i, end)
			if ((quote === '"' || quote === "'") && (text === 'hex' || text === 'unicode')) {
				const stop = endOfString(code, end, file)
				push(STRING, i, stop, code.slice(i, stop))
				i = stop
				continue
			}
			push(IDENT, i, end, text)
			i = end
			continue
		}
		if (c === SLASH) {
			const next = code.charCodeAt(i + 1)
			if (next === SLASH) {
				const stop = lineEnd(code, i, length)
				if (RARE_LINE_BREAK.test(code.slice(i, stop))) throw new Unsupported('unusual line break in a comment', file, i)
				if (code.charCodeAt(i + 2) === SLASH && code.charCodeAt(i + 3) !== SLASH) {
					const { text, end } = readLineDoc(code, i + 3)
					if (text !== '') docs.set(count, text)
					i = end
					continue
				}
				i = stop
				continue
			}
			if (next === STAR) {
				const close = code.indexOf('*/', i + 2)
				if (close === -1) throw new Unsupported('unterminated comment', file, i)
				if (code.charCodeAt(i + 2) === STAR && close > i + 2 && code.charCodeAt(i + 3) !== STAR) {
					const text = readBlockDoc(code, i + 3, close)
					if (text !== '') docs.set(count, text)
				}
				i = close + 2
				continue
			}
		}
		if (kind === 2 || (c === 46 && CLASS[code.charCodeAt(i + 1)] === 2)) {
			let end = i + 1
			while (end < length) {
				const d = code.charCodeAt(end)
				if (isIdentifierPart(d)) end++
				else if (d === 46 && CLASS[code.charCodeAt(end + 1)] === 2) end++
				else if (d === 45 && /^[0-9_.]+[eE]$/.test(code.slice(i, end))) end++
				else break
			}
			push(NUMBER, i, end, code.slice(i, end))
			i = end
			continue
		}
		if (c === 34 || c === 39) {
			const stop = endOfString(code, i, file)
			push(STRING, i, stop, code.slice(i, stop))
			i = stop
			continue
		}
		if (kind !== 4) throw new Unsupported(`unexpected character ${JSON.stringify(code[i])}`, file, i)
		let text = /** @type {string} */ (SINGLE[c])
		const longer = PUNCTUATORS_BY_FIRST.get(c)
		if (longer) {
			for (const candidate of longer) {
				if (code.startsWith(candidate, i)) {
					text = candidate
					break
				}
			}
		}
		push(PUNCT, i, i + text.length, text)
		i += text.length
	}
	push(EOF, length, length, '')
	return { code, file, kinds, texts, starts, ends, docs, count }
}

/**
 * @param {string} code
 * @param {number} open index of the opening quote
 * @param {string} file
 */
const endOfString = (code, open, file) => {
	const quote = code.charCodeAt(open)
	for (let i = open + 1; i < code.length; i++) {
		const c = code.charCodeAt(i)
		if (c === quote) return i + 1
		if (c === LF || c === CR) break
		if (c === BACKSLASH) i += code.charCodeAt(i + 1) === CR && code.charCodeAt(i + 2) === LF ? 2 : 1
	}
	throw new Unsupported('unterminated string', file, open)
}

/**
 * Value of a plain string literal, or undefined when it holds escapes other than the simple ones.
 * @param {string} raw
 */
export const stringValue = (raw) => {
	if (!/^["']/.test(raw)) return undefined
	const body = raw.slice(1, -1)
	if (!body.includes('\\')) return body
	return /^(?:[^\\]|\\["'\\])*$/.test(body) ? body.replace(/\\(.)/g, '$1') : undefined
}
