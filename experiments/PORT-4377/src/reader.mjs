// Forward JSON reader over a random-access byte source, with one fixed window.
//
// A source is `{ size, read(position, target) -> bytesRead }`. Positions are plain numbers, exact up to
// 2^53, and are never narrowed to a machine word. A 32-bit host therefore handles inputs larger than its
// own address space. Nothing here imports from Node.

const QUOTE = 0x22
const BACKSLASH = 0x5c
const OPEN_ARRAY = 0x5b
const CLOSE_ARRAY = 0x5d
const OPEN_OBJECT = 0x7b
const CLOSE_OBJECT = 0x7d
const COLON = 0x3a
const COMMA = 0x2c

export const HEX_LOWER = 0
export const HEX_UPPER = 1
const HEX_INVALID = 2
const HEX_ESCAPE = 4

// Class of every byte that can occur inside a bytecode string.
const HEX_CLASS = new Uint8Array(256).fill(HEX_INVALID)
for (const c of '0123456789abcdef') HEX_CLASS[c.charCodeAt(0)] = HEX_LOWER
for (const c of 'ABCDEF') HEX_CLASS[c.charCodeAt(0)] = HEX_UPPER
HEX_CLASS[BACKSLASH] = HEX_ESCAPE

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const SCALAR = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/

export class JsonSyntaxError extends Error {
	name = 'JsonSyntaxError'
}

export class Reader {
	constructor(source, windowBytes = 1 << 18) {
		if (windowBytes < 16) throw new RangeError('windowBytes must be at least 16')
		this.source = source
		this.buf = new Uint8Array(windowBytes)
		this.base = 0 // absolute position of buf[0]
		this.pos = 0
		this.len = 0
		this.nesting = new Uint8Array(256)
	}

	/** Absolute position of the next unread byte. */
	get at() {
		return this.base + this.pos
	}

	fail(message, at = this.at) {
		throw new JsonSyntaxError(`${message} at byte ${at}`)
	}

	/** Loads the next window. Returns false at the end of the input. */
	refill() {
		this.base += this.len
		this.pos = 0
		this.len = this.source.read(this.base, this.buf)
		return this.len > 0
	}

	/** Makes `count` unread bytes contiguous in the window, if the input still has them. */
	ensure(count) {
		if (this.len - this.pos >= count) return true
		this.buf.copyWithin(0, this.pos, this.len)
		this.base += this.pos
		this.len -= this.pos
		this.pos = 0
		while (this.len < count) {
			const read = this.source.read(this.base + this.len, this.buf.subarray(this.len))
			if (read === 0) return false
			this.len += read
		}
		return true
	}

	/** Skips whitespace and returns the next byte without consuming it, or -1 at the end. */
	peek() {
		for (;;) {
			while (this.pos < this.len) {
				const c = this.buf[this.pos]
				if (c !== 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) return c
				this.pos++
			}
			if (!this.refill()) return -1
		}
	}

	expect(byte) {
		if (this.peek() !== byte) this.fail(`expected ${JSON.stringify(String.fromCharCode(byte))}`)
		this.pos++
	}

	/** Moves past the closing quote of a string whose opening quote was already consumed. */
	finishString() {
		const { buf } = this
		let escaped = false
		// Most JSON strings are short, so try bytes first and use the native search for the long ones.
		const probe = Math.min(this.len, this.pos + 24)
		while (this.pos < probe) {
			const c = buf[this.pos++]
			if (escaped) escaped = false
			else if (c === BACKSLASH) escaped = true
			else if (c === QUOTE) return
		}
		for (;;) {
			if (this.pos >= this.len && !this.refill()) this.fail('unterminated string')
			if (escaped) {
				escaped = false
				this.pos++
				continue
			}
			const start = this.pos
			const found = buf.indexOf(QUOTE, start)
			const end = found === -1 || found >= this.len ? this.len : found
			let run = end
			while (run > start && buf[run - 1] === BACKSLASH) run--
			escaped = ((end - run) & 1) === 1
			this.pos = end
			if (end === found && end < this.len) {
				this.pos++
				if (!escaped) return
				escaped = false
			}
		}
	}

	/** Reads a string token and returns its text. */
	string() {
		this.expect(QUOTE)
		const start = this.at
		const first = this.pos
		const base = this.base
		this.finishString()
		const end = this.at - 1
		const raw = this.base === base ? this.buf.subarray(first, this.pos - 1) : this.slice(start, end)
		let text
		try {
			text = decoder.decode(raw)
		} catch {
			this.fail('invalid UTF-8 in string', start)
		}
		// Unescaped control characters are not valid JSON, so let JSON.parse report them.
		// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
		return /[\\\u0000-\u001f]/.test(text) ? this.parse(`"${text}"`, start) : text
	}

	parse(text, at) {
		try {
			return JSON.parse(text)
		} catch (cause) {
			this.fail(`invalid JSON (${cause.message})`, at)
		}
	}

	/** Copies `[start, end)` out of the source without moving the reader. */
	slice(start, end) {
		return readExactly(this.source, start, new Uint8Array(end - start))
	}

	/** Calls `visit(key)` for each member. `visit` must consume exactly one value. */
	object(visit) {
		this.expect(OPEN_OBJECT)
		if (this.peek() === CLOSE_OBJECT) {
			this.pos++
			return
		}
		for (;;) {
			const key = this.string()
			this.expect(COLON)
			visit(key)
			const next = this.peek()
			if (next !== COMMA && next !== CLOSE_OBJECT) this.fail('expected "," or "}"')
			this.pos++
			if (next === CLOSE_OBJECT) return
		}
	}

	/** Calls `visit()` for each element. `visit` must consume exactly one value. */
	array(visit) {
		this.expect(OPEN_ARRAY)
		if (this.peek() === CLOSE_ARRAY) {
			this.pos++
			return
		}
		for (;;) {
			visit()
			const next = this.peek()
			if (next !== COMMA && next !== CLOSE_ARRAY) this.fail('expected "," or "]"')
			this.pos++
			if (next === CLOSE_ARRAY) return
		}
	}

	/** Consumes a literal `null` if it is next. */
	null() {
		if (this.peek() !== 0x6e) return false
		this.scalar()
		return true
	}

	scalar() {
		const start = this.at
		let text = ''
		for (;;) {
			if (this.pos >= this.len && !this.refill()) break
			const c = this.buf[this.pos]
			if (c === COMMA || c === CLOSE_ARRAY || c === CLOSE_OBJECT || c <= 0x20) break
			text += String.fromCharCode(c)
			if (text.length > 4096) this.fail('scalar is too long', start)
			this.pos++
		}
		if (!SCALAR.test(text)) this.fail('invalid value', start)
	}

	/**
	 * Skips one value and returns its byte range. Nested content is checked for balanced brackets and
	 * terminated strings only, which is what makes multi-gigabyte ASTs cheap to pass over.
	 */
	skip() {
		const first = this.peek()
		const start = this.at
		if (first === -1) this.fail('unexpected end of input')
		if (first === QUOTE) {
			this.pos++
			this.finishString()
		} else if (first === OPEN_OBJECT || first === OPEN_ARRAY) {
			this.skipContainer()
		} else {
			this.scalar()
		}
		return { start, end: this.at }
	}

	skipContainer() {
		const { buf } = this
		let { pos, len, nesting } = this
		let depth = 0
		for (;;) {
			if (pos >= len) {
				this.pos = pos
				if (!this.refill()) this.fail('unterminated value')
				pos = 0
				len = this.len
			}
			const c = buf[pos++]
			if (c === QUOTE) {
				this.pos = pos
				this.finishString()
				pos = this.pos
				len = this.len
			} else if (c === OPEN_OBJECT || c === OPEN_ARRAY) {
				if (depth === nesting.length) {
					const grown = new Uint8Array(depth * 2)
					grown.set(nesting)
					this.nesting = nesting = grown
				}
				nesting[depth++] = c
			} else if (c === CLOSE_OBJECT || c === CLOSE_ARRAY) {
				// Both closing brackets are two code points after their opening bracket.
				if (nesting[--depth] !== c - 2) {
					this.pos = pos - 1
					this.fail('mismatched bracket')
				}
				if (depth === 0) {
					this.pos = pos
					return
				}
			}
		}
	}

	/**
	 * Scans a bytecode string without keeping it. Returns the digit range when it is complete hex, or
	 * null when it is not, which is how solc marks bytecode that still has library placeholders.
	 */
	hex() {
		this.expect(QUOTE)
		this.ensure(2)
		const { buf } = this
		const prefixed = this.len - this.pos >= 2 && buf[this.pos] === 0x30 && buf[this.pos + 1] === 0x78
		const stringStart = this.at
		if (prefixed) this.pos += 2
		const start = this.at
		let kind = 0
		for (;;) {
			if (this.pos >= this.len && !this.refill()) this.fail('unterminated string')
			const from = this.pos
			const found = buf.indexOf(QUOTE, from)
			const to = found === -1 || found >= this.len ? this.len : found
			for (let i = from; i < to; i++) kind |= HEX_CLASS[buf[i]]
			if (kind & HEX_ESCAPE) {
				this.finishString()
				const token = decoder.decode(this.slice(stringStart, this.at - 1))
				return hexLiteral(this.parse(`"${token}"`, stringStart))
			}
			this.pos = to
			if (to === found && to < this.len) {
				this.pos++
				break
			}
		}
		const end = this.at - 1
		if (kind & HEX_INVALID || (end - start) % 2 !== 0) return null
		return { start, end, upper: (kind & HEX_UPPER) !== 0 }
	}

	end() {
		if (this.peek() !== -1) this.fail('trailing data')
	}
}

/** Bytecode spelled with JSON escapes cannot be copied from the source, so keep its text. */
const hexLiteral = (text) => {
	const digits = text.startsWith('0x') ? text.slice(2) : text
	return digits.length % 2 === 0 && /^[0-9a-fA-F]*$/.test(digits) ? { literal: digits.toLowerCase() } : null
}

export const readExactly = (source, position, target) => {
	let filled = 0
	while (filled < target.length) {
		const read = source.read(position + filled, target.subarray(filled))
		if (read === 0) throw new JsonSyntaxError(`input changed while reading at byte ${position + filled}`)
		filled += read
	}
	return target
}

/** A source over bytes that are already in memory. */
export const bytesSource = (bytes) => ({
	size: bytes.length,
	read(position, target) {
		if (position >= bytes.length) return 0
		const chunk = bytes.subarray(position, position + target.length)
		target.set(chunk)
		return chunk.length
	},
})
