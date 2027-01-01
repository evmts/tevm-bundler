/**
 * Error-tolerant, declaration-level Solidity parser.
 *
 * An ABI depends on declarations plus the set of names a body refers to. The parser therefore never builds
 * statement trees: a body becomes a flat list of name references, so a half-typed statement cannot hide the
 * contract around it. Nothing here throws on malformed input; problems are reported in `unit.problems`.
 */

const WORD = 1
const NUM = 2
const STR = 3
const PUNCT = 4

const isWordCode = (c) =>
	(c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36 || c > 127
const isDigit = (c) => c >= 48 && c <= 57

const OPS = new Set(['=>', '**', '<<', '>>', '&&', '||', '==', '!=', '<=', '>=', '++', '--', '->', ':='])

/** @param {string} src */
export const tokenize = (src) => {
	const text = []
	const kind = []
	const pos = []
	/** @type {Map<number, string>} doc comment that directly precedes token i */
	const docs = new Map()
	const problems = []
	const n = src.length
	let i = 0
	/** @type {{ block: boolean, lines: string[], last: number } | undefined} */
	let doc
	/** For a bracket token, the index of its partner. @type {number[]} */
	const match = []
	const open = []
	const push = (k, start) => {
		if (doc) {
			docs.set(text.length, doc.lines.join('\n'))
			doc = undefined
		}
		text.push(src.slice(start, i))
		kind.push(k)
		pos.push(start)
	}
	while (i < n) {
		const c = src.charCodeAt(i)
		if (c === 32 || (c >= 9 && c <= 13)) {
			i++
			continue
		}
		const start = i
		if (c === 47) {
			const d = src.charCodeAt(i + 1)
			if (d === 47) {
				let end = src.indexOf('\n', i)
				if (end === -1) end = n
				const isDoc = src.charCodeAt(i + 2) === 47 && src.charCodeAt(i + 3) !== 47
				if (isDoc) {
					const line = src.slice(i + 3, end).replace(/\r$/, '')
					// `///` lines form one comment only while nothing but indentation separates them.
					if (
						doc &&
						!doc.block &&
						src.slice(doc.last, i).trim() === '' &&
						!/\n[ \t\r]*\n/.test(src.slice(doc.last, i))
					) {
						doc.lines.push(line)
						doc.last = end
					} else doc = { block: false, lines: [line], last: end }
				}
				i = end
				continue
			}
			if (d === 42) {
				let end = src.indexOf('*/', i + 2)
				if (end === -1) {
					problems.push({ at: i, message: 'unterminated comment', scope: 'file' })
					end = n
				}
				if (src.charCodeAt(i + 2) === 42 && src.charCodeAt(i + 3) !== 42 && end > i + 2) {
					const lines = src
						.slice(i + 3, end)
						.split('\n')
						.map((line, j) => (j === 0 ? line : line.replace(/^[ \t]*\*?/, '')).replace(/\r$/, ''))
					doc = { block: true, lines, last: end }
				}
				i = Math.min(n, end + 2)
				continue
			}
		}
		if (c === 34 || c === 39) {
			i++
			while (i < n) {
				const d = src.charCodeAt(i)
				if (d === 92) i += 2
				else if (d === c) break
				else if (d === 10) break
				else i++
			}
			if (i >= n || src.charCodeAt(i) !== c) {
				problems.push({ at: start, message: 'unterminated string' })
				i = Math.min(i, n)
			} else i++
			push(STR, start)
			continue
		}
		if (isDigit(c) || (c === 46 && isDigit(src.charCodeAt(i + 1)))) {
			i++
			while (i < n) {
				const d = src.charCodeAt(i)
				if (isWordCode(d) || (d === 46 && isDigit(src.charCodeAt(i + 1)))) i++
				else if (d === 45 && /^[\d._]+[eE]$/.test(src.slice(start, i))) i++
				else break
			}
			push(NUM, start)
			continue
		}
		if (isWordCode(c)) {
			i++
			while (i < n && isWordCode(src.charCodeAt(i))) i++
			push(WORD, start)
			continue
		}
		i += OPS.has(src.slice(i, i + 2)) ? 2 : 1
		if (c === 40 || c === 91 || c === 123) open.push(text.length)
		else if ((c === 41 || c === 93 || c === 125) && open.length > 0) {
			const partner = /** @type {number} */ (open[open.length - 1])
			if (text[partner] === (c === 41 ? '(' : c === 93 ? '[' : '{')) {
				open.pop()
				match[partner] = text.length
				match[text.length] = partner
			}
		}
		push(PUNCT, start)
	}
	return { text, kind, pos, docs, problems, match }
}

const VISIBILITY = new Set(['public', 'private', 'internal', 'external'])
const MUTABILITY = new Set(['pure', 'view', 'payable'])
const LOCATIONS = new Set(['memory', 'storage', 'calldata', 'transient'])
const ELEMENTARY = /^(?:address|bool|string|bytes(?:[1-9]|[12]\d|3[0-2])?|u?int(?:\d+)?|fixed|ufixed)$/
export const isElementary = (word) => ELEMENTARY.test(word)
const STATEMENT_WORDS = new Set(
	'if else for while do return returns try catch unchecked new delete emit revert is as memory storage calldata true false using import pragma virtual override indexed anonymous public private internal external pure view payable constant immutable'.split(
		' ',
	),
)
const MEMBER_START = new Set([
	'function',
	'constructor',
	'modifier',
	'event',
	'error',
	'contract',
	'library',
	'interface',
])

class SyntaxProblem extends Error {}

/** Parse one source file into declarations. @param {string} src */
export const parseUnit = (src) => {
	const T = tokenize(src)
	const { text, kind, pos, docs, match } = T
	const end = text.length
	const problems = T.problems
	let p = 0

	const fail = (message) => {
		throw new SyntaxProblem(message)
	}
	const eat = (t) => {
		if (text[p] !== t || kind[p] === STR) fail(`expected ${t} but found ${text[p] ?? 'end of file'}`)
		p++
	}
	const maybe = (t) => {
		if (text[p] !== t || kind[p] === STR) return false
		p++
		return true
	}
	const ident = () => {
		if (kind[p] !== WORD) fail(`expected a name but found ${text[p] ?? 'end of file'}`)
		return text[p++]
	}
	const path = () => {
		const parts = [ident()]
		while (text[p] === '.' && kind[p + 1] === WORD) {
			parts.push(text[p + 1])
			p += 2
		}
		return parts
	}
	const isName = (i) => kind[i] === WORD && !STATEMENT_WORDS.has(text[i])

	/** Index just past the bracket that closes the one at `i`. */
	const skipGroup = (i) => {
		let depth = 0
		for (; i < end; i++) {
			if (kind[i] !== PUNCT) continue
			const t = text[i]
			if (t === '(' || t === '[' || t === '{') depth++
			else if (t === ')' || t === ']' || t === '}') {
				if (--depth === 0) return i + 1
			}
		}
		fail('unclosed bracket')
	}

	const type = () => {
		let t
		const word = text[p]
		if (word === 'mapping') {
			p++
			eat('(')
			const key = type()
			const keyName = isName(p) ? ident() : ''
			eat('=>')
			const val = type()
			const valName = isName(p) ? ident() : ''
			eat(')')
			t = { k: 'map', key, keyName, val, valName }
		} else if (word === 'function') {
			p++
			const params = parameters()
			let vis = 'internal'
			let mut = 'nonpayable'
			for (;;) {
				if (VISIBILITY.has(text[p])) vis = text[p++]
				else if (MUTABILITY.has(text[p])) mut = text[p++]
				else break
			}
			const returns = maybe('returns') ? parameters() : []
			t = { k: 'fn', params, returns, vis, mut }
		} else if (isElementary(word)) {
			p++
			if (word === 'address' && maybe('payable')) t = { k: 'el', n: 'address payable' }
			else t = { k: 'el', n: word === 'uint' ? 'uint256' : word === 'int' ? 'int256' : word }
		} else {
			if (STATEMENT_WORDS.has(word)) fail(`expected a type but found ${word}`)
			t = { k: 'path', p: path() }
		}
		while (text[p] === '[') {
			const close = skipGroup(p) - 1
			t = { k: 'arr', base: t, len: close === p + 1 ? null : text.slice(p + 1, close) }
			p = close + 1
		}
		return t
	}

	const parameters = () => {
		eat('(')
		const list = []
		if (maybe(')')) return list
		for (;;) {
			const param = { type: type(), name: '', loc: '', indexed: false }
			while (LOCATIONS.has(text[p]) || text[p] === 'indexed') {
				if (text[p] === 'indexed') param.indexed = true
				else param.loc = text[p]
				p++
			}
			if (kind[p] === WORD) param.name = ident()
			list.push(param)
			if (maybe(')')) return list
			eat(',')
		}
	}

	/**
	 * Index just past the body opening at `i`. `function name`, `modifier name` and friends cannot occur inside a
	 * statement block, so meeting one proves that the body was left unclosed; the body then ends there.
	 */
	const skipBody = (i) => {
		let depth = 0
		const open = i
		for (; i < end; i++) {
			const t = text[i]
			if (kind[i] === PUNCT) {
				if (t === '{') depth++
				else if (t === '}' && --depth === 0) return { next: i + 1, close: i }
			} else if (t === 'assembly' && kind[i] === WORD) {
				// Yul has its own `function name()`.
				let j = i + 1
				while (j < end && text[j] !== '{' && text[j] !== ';') j++
				if (text[j] === '{' && match[j] !== undefined) i = match[j]
			} else if (kind[i] === WORD && MEMBER_START.has(t) && i > open + 1 && isMemberStart(i)) {
				problems.push({ at: pos[open], message: 'unclosed body' })
				return { next: i, close: i }
			}
		}
		problems.push({ at: pos[open], message: 'unclosed body' })
		// Leave the closing brace of the enclosing contract to the contract.
		return { next: text[end - 1] === '}' ? end - 1 : end, close: end }
	}
	const isMemberStart = (i) => {
		const t = text[i]
		if (text[i - 1] === '.') return false
		if (t === 'constructor') return text[i + 1] === '('
		if (kind[i + 1] !== WORD) return false
		if (t === 'function') return text[i + 2] === '('
		if (t === 'modifier') return text[i + 2] === '(' || text[i + 2] === '{' || text[i + 2] === 'virtual'
		if (t === 'event' || t === 'error') return text[i + 2] === '('
		return text[i + 2] === '{' || text[i + 2] === 'is'
	}

	/** Number of arguments of the call opening at `i`; `{a: 1}` named arguments are counted by their colons. */
	const countArgs = (i) => {
		if (text[i + 1] === ')') return 0
		const named = text[i + 1] === '{'
		if (named && text[i + 2] === '}') return 0
		let depth = 0
		let count = 1
		for (; i < end; i++) {
			if (kind[i] !== PUNCT) continue
			const t = text[i]
			if (t === '(' || t === '[' || t === '{') depth++
			else if (t === ')' || t === ']' || t === '}') {
				if (--depth === 0) return count
			} else if (t === ',' && depth === (named ? 2 : 1)) count++
		}
		return count
	}

	/**
	 * The postfix expression whose last token is `i`, read right to left: the receiver of `.member` and calls.
	 * Returns null for operands that are not names, calls, or index accesses.
	 */
	const postfix = (i, from) => {
		if (i < from) return null
		if (kind[i] === WORD) {
			if (text[i - 1] === '.' && i - 1 > from) return { e: 'mem', of: postfix(i - 2, from), n: text[i] }
			return { e: 'id', n: text[i] }
		}
		const start = match[i]
		if (start === undefined || start <= from) return null
		if (text[i] === ']') return { e: 'idx', of: postfix(start - 1, from) }
		if (text[i] !== ')') return null
		let callee = start - 1
		// `f{value: 1}(x)`
		if (text[callee] === '}' && match[callee] !== undefined) callee = match[callee] - 1
		if (kind[callee] === WORD && STATEMENT_WORDS.has(text[callee]) && text[callee] !== 'payable') return null
		const f = postfix(callee, from)
		return f && { e: 'call', f, args: countArgs(start) }
	}

	/** Flatten tokens [from, to) into name references and local declarations. */
	const summarize = (from, to) => {
		const refs = []
		/** @type {Record<string, any>} */
		const locals = Object.create(null)
		const declare = (name, t) => {
			locals[name] = name in locals && JSON.stringify(locals[name]) !== JSON.stringify(t) ? null : t
		}
		for (let i = from; i < to; i++) {
			if (kind[i] !== WORD) continue
			const word = text[i]
			if (word === 'assembly') {
				let j = i + 1
				while (j < to && text[j] !== '{') j++
				let depth = 0
				for (; j < to; j++) {
					if (kind[j] !== PUNCT) continue
					if (text[j] === '{') depth++
					else if (text[j] === '}' && --depth === 0) break
				}
				i = j
				continue
			}
			const onValue = text[i - 1] === '.' && i > from
			if (!onValue && STATEMENT_WORDS.has(word)) continue
			if (!onValue && (isElementary(word) || word === 'mapping' || word === 'function')) {
				const at = p
				p = i
				try {
					const t = type()
					while (LOCATIONS.has(text[p])) p++
					if (isName(p)) declare(text[p], t)
				} catch (e) {
					if (!(e instanceof SyntaxProblem)) throw e
				}
				p = at
				continue
			}
			const chain = onValue ? [null, word] : [word]
			let j = i + 1
			while (text[j] === '.' && kind[j + 1] === WORD && j + 1 < to) {
				chain.push(text[j + 1])
				j += 2
			}
			const last = j - 1
			if (!onValue) {
				// `Some.Type[] memory name`
				let k = j
				let wrap = 0
				while (text[k] === '[') {
					let depth = 0
					for (; k < to; k++) {
						if (text[k] === '[') depth++
						else if (text[k] === ']' && --depth === 0) break
					}
					k++
					wrap++
				}
				const located = LOCATIONS.has(text[k])
				while (LOCATIONS.has(text[k])) k++
				if (k < to && isName(k) && (located || /^(?:=|;|,|\))$/.test(text[k + 1] ?? ''))) {
					let t = { k: 'path', p: chain }
					for (; wrap > 0; wrap--) t = { k: 'arr', base: t, len: null }
					declare(text[k], t)
					i = j - 1
					continue
				}
			}
			let at = j
			if (text[at] === '{' && kind[at + 1] === WORD && text[at + 2] === ':') {
				let depth = 0
				for (; at < to; at++) {
					if (text[at] === '{') depth++
					else if (text[at] === '}' && --depth === 0) break
				}
				at++
			}
			refs.push({ x: postfix(last, from), args: text[at] === '(' && at < to ? countArgs(at) : -1 })
			i = j - 1
		}
		return { refs, locals }
	}

	const usingDirective = () => {
		p++
		const u = { fns: [], ops: [], lib: null, target: null, global: false }
		if (maybe('{')) {
			while (text[p] !== '}') {
				const name = path()
				if (maybe('as')) {
					u.ops.push(name)
					p++
				} else u.fns.push(name)
				if (!maybe(',')) break
			}
			eat('}')
		} else u.lib = path()
		eat('for')
		if (!maybe('*')) u.target = type()
		u.global = maybe('global')
		eat(';')
		return u
	}

	/** A declaration legal both in a file and in a contract. Returns undefined when `p` starts none. */
	const commonDeclaration = (doc) => {
		const at = pos[p]
		const word = text[p]
		if (word === 'struct') {
			p++
			const name = ident()
			eat('{')
			const members = []
			while (!maybe('}')) {
				const t = type()
				members.push({ type: t, name: ident() })
				eat(';')
			}
			return { d: 'struct', name, members, at }
		}
		if (word === 'enum') {
			p++
			const name = ident()
			eat('{')
			while (!maybe('}')) {
				ident()
				maybe(',')
			}
			return { d: 'enum', name, at }
		}
		if (word === 'type' && kind[p + 1] === WORD && text[p + 2] === 'is') {
			p++
			const name = ident()
			p++
			const base = type()
			eat(';')
			return { d: 'udvt', name, base, at }
		}
		if ((word === 'event' || word === 'error') && kind[p + 1] === WORD && text[p + 2] === '(') {
			p++
			const name = ident()
			const params = parameters()
			const anonymous = maybe('anonymous')
			eat(';')
			return { d: word, name, params, anonymous, doc, at }
		}
		if (['function', 'constructor', 'fallback', 'receive', 'modifier'].includes(word)) {
			// `function (uint) external f;` is a variable of function type.
			if (!(word === 'function' && text[p + 1] === '(')) return callable(doc)
		}
		return undefined
	}

	const callable = (doc) => {
		const at = pos[p]
		const d = text[p++]
		let name = ''
		if (d === 'function' || d === 'modifier') name = ident()
		const params = d === 'modifier' && text[p] !== '(' ? [] : parameters()
		const f = {
			d,
			name,
			params,
			returns: [],
			vis: '',
			mut: 'nonpayable',
			virtual: false,
			implemented: false,
			doc,
			at,
			body: { refs: [], locals: Object.create(null) },
		}
		for (;;) {
			const t = text[p]
			if (VISIBILITY.has(t)) f.vis = text[p++]
			else if (MUTABILITY.has(t)) f.mut = text[p++]
			else if (maybe('virtual')) f.virtual = true
			else if (t === 'override') {
				p++
				if (text[p] === '(') p = skipGroup(p)
			} else if (t === 'returns') {
				p++
				f.returns = parameters()
			} else if (isName(p)) {
				const start = p
				path()
				if (text[p] === '(') p = skipGroup(p)
				const invoked = summarize(start, p)
				if (invoked.refs.length === 0) fail(`expected a modifier but found ${text[start]}`)
				if (text[p - 1] !== ')') invoked.refs[0].args = 0
				f.body.refs.push(...invoked.refs)
			} else break
		}
		if (maybe(';')) return f
		if (text[p] !== '{') fail(`expected a body but found ${text[p] ?? 'end of file'}`)
		const { next, close } = skipBody(p)
		const inner = summarize(p + 1, close)
		f.body.refs.push(...inner.refs)
		f.body.locals = inner.locals
		f.implemented = true
		// Masked so that edits inside the body leave the declaration fingerprint alone.
		masked.push([p, next])
		p = next
		return f
	}

	const variable = (doc) => {
		const at = pos[p]
		const v = { d: 'var', name: '', type: type(), vis: 'internal', constant: false, init: null, value: null, doc, at }
		for (;;) {
			const t = text[p]
			if (VISIBILITY.has(t)) v.vis = text[p++]
			else if (t === 'constant') {
				v.constant = true
				p++
			} else if (t === 'immutable' || t === 'transient') p++
			else if (t === 'override') {
				p++
				if (text[p] === '(') p = skipGroup(p)
			} else break
		}
		v.name = ident()
		if (maybe('=')) {
			const start = p
			while (p < end && !(text[p] === ';' && kind[p] === PUNCT)) {
				if (kind[p] === PUNCT && (text[p] === '(' || text[p] === '[' || text[p] === '{')) p = skipGroup(p)
				else if (text[p] === '}') fail('expected ;')
				else p++
			}
			v.init = summarize(start, p)
			if (v.constant) v.value = text.slice(start, p)
		}
		eat(';')
		return v
	}

	/** Skip to where the next declaration may start after a broken one. */
	const recover = (start, inContract) => {
		if (p <= start) p = start + 1
		let depth = 0
		for (; p < end; p++) {
			if (kind[p] === WORD && p > start && MEMBER_START.has(text[p]) && isMemberStart(p)) return
			if (kind[p] !== PUNCT) continue
			if (text[p] === '{') depth++
			else if (text[p] === '}') {
				if (depth === 0) {
					if (inContract) return
				} else if (--depth === 0) {
					p++
					return
				}
			} else if (text[p] === ';' && depth === 0) {
				p++
				return
			}
		}
	}

	const contract = (doc) => {
		const at = pos[p]
		const abstract = maybe('abstract')
		const d = ident()
		const name = ident()
		const c = { d: 'contract', kind: d, abstract, name, bases: [], members: [], usings: [], broken: [], doc, at }
		// `layout at <expression>` may stand on either side of the base list.
		const layout = () => {
			if (text[p] !== 'layout') return
			while (p < end && text[p] !== '{' && text[p] !== 'is') p++
		}
		layout()
		if (maybe('is')) {
			do {
				const start = p
				const base = path()
				if (text[p] === '(') p = skipGroup(p)
				c.bases.push({ path: base, args: summarize(start + base.length * 2 - 1, p) })
			} while (maybe(','))
		}
		layout()
		eat('{')
		members(c)
		return c
	}

	const members = (c) => {
		for (;;) {
			if (p >= end) {
				problems.push({ at: c.at, message: `unclosed ${c.kind} ${c.name}` })
				return
			}
			if (maybe('}')) return
			if (/^(?:contract|library|interface|abstract)$/.test(text[p]) && kind[p] === WORD && kind[p + 1] === WORD) {
				problems.push({ at: c.at, message: `unclosed ${c.kind} ${c.name}` })
				return
			}
			const start = p
			const doc = docs.get(p)
			try {
				if (text[p] === 'using') c.usings.push(usingDirective())
				else c.members.push(commonDeclaration(doc) ?? variable(doc))
			} catch (e) {
				if (!(e instanceof SyntaxProblem)) throw e
				problems.push({ at: pos[start], message: e.message })
				c.broken.push(MEMBER_START.has(text[start]) ? (text[start + 1] ?? '') : '')
				recover(start, true)
			}
		}
	}

	/** Token ranges left out of the fingerprint. @type {Array<[number, number]>} */
	const masked = []
	const unit = { imports: [], decls: [], usings: [], broken: [], problems, fingerprint: '' }
	/** @type {any} */
	let lastContract
	while (p < end) {
		const start = p
		const doc = docs.get(p)
		const word = text[p]
		try {
			if (word === 'pragma') {
				while (p < end && text[p] !== ';') p++
				p++
			} else if (word === 'import') {
				p++
				const imp = { path: '', alias: '', names: null }
				if (kind[p] === STR) {
					imp.path = text[p++].slice(1, -1)
					if (maybe('as')) imp.alias = ident()
				} else if (maybe('*')) {
					eat('as')
					imp.alias = ident()
					eat('from')
					imp.path = text[p++].slice(1, -1)
				} else {
					eat('{')
					imp.names = []
					while (!maybe('}')) {
						const name = ident()
						imp.names.push([name, maybe('as') ? ident() : name])
						maybe(',')
					}
					eat('from')
					if (kind[p] !== STR) fail('expected an import path')
					imp.path = text[p++].slice(1, -1)
				}
				eat(';')
				unit.imports.push(imp)
			} else if (word === 'using') unit.usings.push(usingDirective())
			else if (
				(word === 'abstract' && text[p + 1] === 'contract') ||
				((word === 'contract' || word === 'library' || word === 'interface') && kind[p + 1] === WORD)
			) {
				lastContract = contract(doc)
				unit.decls.push(lastContract)
			} else {
				const isMember =
					lastContract &&
					(/^(?:constructor|modifier|receive|fallback)$/.test(word) || (word === 'function' && hasVisibility(p)))
				if (isMember) {
					// A stray `}` closed the contract early. Contract members cannot live in a file: hand them back.
					problems.push({ at: pos[p], message: `declaration after the end of ${lastContract.name}` })
					members(lastContract)
				} else unit.decls.push(commonDeclaration(doc) ?? variable(doc))
			}
		} catch (e) {
			if (!(e instanceof SyntaxProblem)) throw e
			problems.push({ at: pos[start] ?? src.length, message: e.message })
			unit.broken.push(MEMBER_START.has(text[start]) ? (text[start + 1] ?? '') : '')
			recover(start, false)
		}
	}

	function hasVisibility(i) {
		for (; i < end && text[i] !== '{' && text[i] !== ';'; i++) if (VISIBILITY.has(text[i])) return true
		return false
	}

	unit.fingerprint = fingerprint(T, masked, unit)
	return unit
}

/** Everything the ABI can depend on: tokens and docs outside bodies, plus what each body refers to. */
const fingerprint = (T, masked, unit) => {
	const parts = []
	let from = 0
	for (const [start, stop] of masked) {
		if (start > from) parts.push(T.text.slice(from, start).join(' '))
		parts.push('{}')
		from = stop
	}
	parts.push(T.text.slice(from).join(' '))
	for (const [, doc] of T.docs) parts.push(doc)
	const bodies = (members) => {
		for (const m of members) {
			if (m.body) parts.push(m.name, JSON.stringify([m.implemented, m.body]))
			if (m.members && m.d === 'contract') bodies(m.members)
		}
	}
	bodies(unit.decls)
	return parts.join('\u0000')
}
