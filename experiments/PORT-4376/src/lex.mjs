/**
 * Solidity tokenizer. One pass, no regular expressions, no per-token objects.
 *
 * Tokens live in parallel typed arrays and text is sliced only when asked for, so a function body that
 * the caller skips costs its characters once and nothing else. Brackets are matched here, which makes
 * skipping a body a single array read.
 */
import { Abstain } from './abstain.mjs'

export const EOF = 0
export const ID = 1
export const NUM = 2
export const STR = 3
/** Punctuation tokens store the character code itself, all of which are > 3. */

const IDENT = new Uint8Array(128)
const DIGIT = new Uint8Array(128)
for (let c = 0; c < 128; c++) {
	const ch = String.fromCharCode(c)
	if (/[A-Za-z0-9_$]/.test(ch)) IDENT[c] = 1
	if (/[0-9]/.test(ch)) DIGIT[c] = 1
}

const isBlank = (/** @type {number} */ c) => c === 32 || c === 9 || c === 10 || c === 13

/**
 * @typedef {object} Tokens
 * @property {string} src
 * @property {number} n token count, not counting the EOF sentinel at index n
 * @property {Uint8Array} kind
 * @property {Int32Array} start
 * @property {Int32Array} end
 * @property {Int32Array} match index of the partner bracket, or -1
 * @property {Map<number, string>} docs NatSpec text that immediately precedes a token
 */

/**
 * @param {string} src
 * @returns {Tokens}
 */
export const lex = (src) => {
	const len = src.length
	// A token is at least one character, but realistic sources average well above four.
	let cap = (len >> 2) + 16
	let kind = new Uint8Array(cap)
	let start = new Int32Array(cap)
	let end = new Int32Array(cap)
	let match = new Int32Array(cap)
	/** @type {Map<number, string>} */
	const docs = new Map()
	/** @type {number[]} */
	const open = []
	/** @type {string | undefined} */
	let doc
	let n = 0
	let i = 0

	while (i < len) {
		const c = src.charCodeAt(i)
		if (isBlank(c)) {
			i++
			continue
		}
		if (c === 47 /* / */) {
			const d = src.charCodeAt(i + 1)
			if (d === 47) {
				if (src.charCodeAt(i + 2) === 47 && src.charCodeAt(i + 3) !== 47) {
					const block = lineDoc(src, i)
					doc = block.text
					i = block.end
				} else {
					i = endOfLine(src, i)
				}
				continue
			}
			if (d === 42 /* * */) {
				const close = src.indexOf('*/', i + 2)
				if (close === -1) throw new Abstain('lex', 'unterminated comment')
				// Exactly two stars open a doc comment. A longer run is an ordinary banner.
				if (src.charCodeAt(i + 2) === 42 && close > i + 2 && src.charCodeAt(i + 3) !== 42)
					doc = blockDoc(src, i + 3, close)
				i = close + 2
				continue
			}
		}
		if (n + 1 >= cap) {
			cap *= 2
			kind = grow(kind, new Uint8Array(cap))
			start = grow(start, new Int32Array(cap))
			end = grow(end, new Int32Array(cap))
			match = grow(match, new Int32Array(cap))
		}
		if (doc !== undefined) {
			docs.set(n, doc)
			doc = undefined
		}
		start[n] = i
		match[n] = -1
		if (c < 128 && DIGIT[c] === 1) {
			i++
			for (;;) {
				const d = src.charCodeAt(i)
				if (!(d < 128 && (IDENT[d] === 1 || d === 46))) break
				i++
			}
			kind[n] = NUM
		} else if (c < 128 && IDENT[c] === 1) {
			i++
			while (src.charCodeAt(i) < 128 && IDENT[src.charCodeAt(i)] === 1) i++
			kind[n] = ID
		} else if (c === 34 || c === 39) {
			i++
			for (;;) {
				if (i >= len) throw new Abstain('lex', 'unterminated string')
				const d = src.charCodeAt(i)
				if (d === c) break
				if (d === 10 || d === 13) throw new Abstain('lex', 'line break in string')
				i += d === 92 ? 2 : 1
			}
			i++
			kind[n] = STR
		} else if (c > 126 || c < 32) {
			// Includes a byte order mark: solc rejects it, so solc should be the one to say so.
			throw new Abstain('lex', `character U+${c.toString(16).padStart(4, '0')}`)
		} else {
			i++
			kind[n] = c
			if (c === 40 || c === 91 || c === 123) open.push(n)
			else if (c === 41 || c === 93 || c === 125) {
				const partner = open.pop()
				// '(' is 40/41 while '[' and '{' are two apart
				if (partner === undefined || c - /** @type {number} */ (kind[partner]) !== (c === 41 ? 1 : 2)) {
					throw new Abstain('lex', 'unbalanced bracket')
				}
				match[partner] = n
				match[n] = partner
			}
		}
		end[n] = i
		n++
	}
	if (open.length > 0) throw new Abstain('lex', 'unclosed bracket')
	start[n] = end[n] = len
	kind[n] = EOF
	return { src, n, kind, start, end, match, docs }
}

/**
 * @template {Uint8Array | Int32Array} T
 * @param {T} from
 * @param {T} to
 * @returns {T}
 */
const grow = (from, to) => {
	to.set(from)
	return to
}

/** @param {string} src @param {number} i */
const endOfLine = (src, i) => {
	for (; i < src.length; i++) {
		const c = src.charCodeAt(i)
		if (c === 10 || c === 13) return i
		if (c === 0x2028 || c === 0x2029) throw new Abstain('lex', 'unicode line separator')
	}
	return i
}

/**
 * Joins a run of `///` lines. The lines must be consecutive, and `////` ends the run.
 * @param {string} src
 * @param {number} i index of the first slash
 */
const lineDoc = (src, i) => {
	let text = ''
	let first = true
	for (;;) {
		i += 3
		const stop = endOfLine(src, i)
		if (first) while (i < stop && (src.charCodeAt(i) === 32 || src.charCodeAt(i) === 9)) i++
		const line = src.slice(i, stop)
		if (first) text = line
		else if (line !== '') text += `\n${line}`
		first = false
		let next = stop
		if (src.charCodeAt(next) === 13 && src.charCodeAt(next + 1) === 10) next += 2
		else if (next < src.length) next += 1
		while (src.charCodeAt(next) === 32 || src.charCodeAt(next) === 9) next++
		if (src.startsWith('///', next) && src.charCodeAt(next + 3) !== 47) {
			i = next
			continue
		}
		return { text, end: stop }
	}
}

/**
 * Text of a block doc comment with the leading `*` of each line removed. Lines that hold only the star are dropped,
 * and a line that starts with two stars keeps them and joins the previous line, which is what solc does.
 * @param {string} src
 * @param {number} from first character after the opening
 * @param {number} close index of the closing
 */
const blockDoc = (src, from, close) => {
	let text = ''
	let i = from
	while (i < close && (src.charCodeAt(i) === 32 || src.charCodeAt(i) === 9)) i++
	for (;;) {
		let stop = i
		while (stop < close && src.charCodeAt(stop) !== 10 && src.charCodeAt(stop) !== 13) stop++
		text += src.slice(i, stop)
		if (stop >= close) return text
		i = stop
		let join = true
		for (;;) {
			while (i < close && isBlank(src.charCodeAt(i))) i++
			if (i >= close) return text
			if (src.charCodeAt(i) !== 42) break
			if (src.charCodeAt(i + 1) === 42) {
				join = false
				break
			}
			i++
			const c = src.charCodeAt(i)
			if (c !== 10 && c !== 13) break
		}
		if (join && text !== '') text += '\n'
	}
}
