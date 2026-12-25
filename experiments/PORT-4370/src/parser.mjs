/**
 * Recursive-descent Solidity parser.
 *
 * Declarations are parsed eagerly. Function and modifier bodies are only skipped by brace
 * matching here, and parsed on demand by `parseBody`, because most queries never need them.
 *
 * Nodes are plain objects with a `t` tag. `pos` is a source offset.
 */
import { EOF, IDENT, NUMBER, PUNCT, STRING, stringValue, tokenize, Unsupported } from './lexer.mjs'

/** @typedef {{ t: string, pos: number, [key: string]: any }} Node */

const ELEMENTARY =
	/^(?:u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?|bytes(?:[1-9]|[12]\d|3[0-2])?|address|bool|string)$/
const elementaryCache = new Map()
/** @param {string} name */
export const isElementary = (name) => {
	let known = elementaryCache.get(name)
	if (known === undefined) {
		known = ELEMENTARY.test(name)
		elementaryCache.set(name, known)
	}
	return known
}

const LOCATIONS = new Set(['memory', 'storage', 'calldata'])
const VISIBILITY = new Set(['public', 'private', 'internal', 'external'])
const MUTABILITY = new Set(['pure', 'view', 'payable'])
const UNITS = new Set(['wei', 'gwei', 'ether', 'seconds', 'minutes', 'hours', 'days', 'weeks'])
/** Reserved words that can never start or be a name. Meeting one as a name means our reading is wrong. */
const KEYWORDS = new Set(
	`abstract anonymous as assembly break catch constant constructor continue contract delete do else emit enum event
	external false for function if immutable import indexed interface internal is library mapping memory modifier new
	override payable pragma private public pure return returns storage calldata struct true try type unchecked using view
	virtual while`.split(/\s+/),
)
const BINARY_PRECEDENCE = new Map(
	Object.entries({
		'||': 1,
		'&&': 2,
		'==': 3,
		'!=': 3,
		'<': 4,
		'>': 4,
		'<=': 4,
		'>=': 4,
		'|': 5,
		'^': 6,
		'&': 7,
		'<<': 8,
		'>>': 8,
		'>>>': 8,
		'+': 9,
		'-': 9,
		'*': 10,
		'/': 10,
		'%': 10,
		'**': 11,
	}),
)
const ASSIGNMENT = new Set(['=', '|=', '^=', '&=', '<<=', '>>=', '>>>=', '+=', '-=', '*=', '/=', '%='])

class Parser {
	/** @param {import('./lexer.mjs').Tokens} tokens @param {number} [index] */
	constructor(tokens, index = 0) {
		this.tokens = tokens
		this.kinds = tokens.kinds
		this.texts = tokens.texts
		this.i = index
	}

	/** @param {string} reason @returns {never} */
	fail(reason) {
		throw new Unsupported(`${reason} near ${JSON.stringify(this.texts[this.i] ?? '')}`, this.tokens.file, this.pos())
	}
	pos() {
		return /** @type {number} */ (this.tokens.starts[this.i])
	}
	/** @param {string} text */
	is(text) {
		// String tokens keep their quotes, so they never equal a word or punctuator.
		return this.texts[this.i] === text
	}
	/** @param {number} offset */
	peek(offset) {
		return this.texts[this.i + offset]
	}
	/** @param {string} text */
	accept(text) {
		if (this.texts[this.i] !== text) return false
		this.i++
		return true
	}
	/** @param {string} text */
	expect(text) {
		if (this.texts[this.i] !== text) this.fail(`expected ${JSON.stringify(text)}`)
		this.i++
	}
	isName(offset = 0) {
		const index = this.i + offset
		return this.kinds[index] === IDENT && !KEYWORDS.has(/** @type {string} */ (this.texts[index]))
	}
	name() {
		if (!this.isName()) this.fail('expected a name')
		return /** @type {string} */ (this.texts[this.i++])
	}
	path() {
		const names = [this.name()]
		while (this.is('.') && this.kinds[this.i + 1] === IDENT) {
			this.i++
			names.push(/** @type {string} */ (this.texts[this.i++]))
		}
		return names
	}
	doc() {
		return this.tokens.docs.get(this.i)
	}
	/** Index of the token after the bracket that closes the one at `index`. @param {number} index */
	skipBalanced(index) {
		let depth = 0
		for (let i = index; ; i++) {
			if (this.kinds[i] === EOF) {
				this.i = i
				this.fail('unbalanced brackets')
			}
			if (this.kinds[i] !== PUNCT) continue
			const text = this.texts[i]
			if (text === '(' || text === '[' || text === '{') depth++
			else if (text === ')' || text === ']' || text === '}') {
				depth--
				if (depth === 0) return i + 1
			}
		}
	}

	// Declarations

	unit() {
		/** @type {Node[]} */
		const decls = []
		/** @type {Node[]} */
		const imports = []
		/** @type {Node[]} */
		const using = []
		/** @type {string[][]} */
		const pragmas = []
		while (this.kinds[this.i] !== EOF) {
			const pos = this.pos()
			switch (this.texts[this.i]) {
				case 'pragma': {
					const words = []
					this.i++
					while (!this.is(';')) {
						if (this.kinds[this.i] === EOF) this.fail('unterminated pragma')
						words.push(/** @type {string} */ (this.texts[this.i++]))
					}
					this.i++
					pragmas.push(words)
					break
				}
				case 'import':
					imports.push(this.importDirective())
					break
				case 'using':
					using.push(this.usingDirective())
					break
				case 'abstract':
				case 'contract':
				case 'interface':
				case 'library':
					decls.push(this.contract())
					break
				case 'struct':
					decls.push(this.struct())
					break
				case 'enum':
					decls.push(this.enum())
					break
				case 'type':
					decls.push(this.valueType())
					break
				case 'event':
					decls.push(this.event())
					break
				case 'function':
					decls.push(this.function())
					break
				default:
					if (this.isErrorDefinition()) decls.push(this.error())
					else {
						const variable = this.stateVariable()
						if (!variable.constant) this.fail('unexpected file-level declaration')
						decls.push(variable)
					}
			}
			if (this.pos() === pos) this.fail('parser made no progress')
		}
		return { decls, imports, using, pragmas }
	}
	isErrorDefinition() {
		return this.is('error') && this.isName(1) && this.peek(2) === '('
	}
	importDirective() {
		const pos = this.pos()
		this.expect('import')
		/** @type {{ name: string, alias: string }[] | undefined} */
		let symbols
		let unitAlias
		if (this.accept('*')) {
			this.expect('as')
			unitAlias = this.name()
			this.expect('from')
		} else if (this.accept('{')) {
			symbols = []
			while (!this.accept('}')) {
				const name = this.name()
				symbols.push({ name, alias: this.accept('as') ? this.name() : name })
				if (!this.is('}')) this.expect(',')
			}
			this.expect('from')
		}
		if (this.kinds[this.i] !== STRING) this.fail('expected an import path')
		const path = stringValue(/** @type {string} */ (this.texts[this.i++]))
		if (path === undefined) this.fail('escaped import path')
		if (symbols === undefined && unitAlias === undefined && this.accept('as')) unitAlias = this.name()
		this.expect(';')
		return { t: 'Import', pos, path, symbols, unitAlias }
	}
	usingDirective() {
		const pos = this.pos()
		this.expect('using')
		/** @type {{ path: string[], operator?: string }[] | undefined} */
		let functions
		let library
		if (this.accept('{')) {
			functions = []
			while (!this.accept('}')) {
				const path = this.path()
				functions.push(this.accept('as') ? { path, operator: this.texts[this.i++] } : { path })
				if (!this.is('}')) this.expect(',')
			}
		} else library = this.path()
		this.expect('for')
		const target = this.accept('*') ? undefined : this.type()
		const global = this.accept('global')
		this.expect(';')
		return { t: 'Using', pos, functions, library, target, global }
	}
	contract() {
		const pos = this.pos()
		const doc = this.doc()
		const abstract = this.accept('abstract')
		const kind = this.texts[this.i++]
		if (kind !== 'contract' && kind !== 'interface' && kind !== 'library') this.fail('expected a contract')
		const name = this.name()
		/** @type {{ path: string[], args?: [number, number], pos: number }[]} */
		const bases = []
		for (let more = true; more; ) {
			more = false
			if (this.accept('is')) {
				more = true
				do {
					const base = { pos: this.pos(), path: this.path(), args: undefined }
					if (this.is('(')) base.args = /** @type {any} */ (this.span())
					bases.push(base)
				} while (this.accept(','))
			} else if (this.is('layout') && this.peek(1) === 'at') {
				more = true
				this.i += 2
				this.expression()
			}
		}
		this.expect('{')
		/** @type {Node} */
		const node = { t: 'Contract', pos, doc, abstract, kind, name, bases, members: [], using: [] }
		while (!this.accept('}')) {
			const word = this.texts[this.i]
			/** @type {Node} */
			let member
			if (word === 'using') {
				node.using.push(this.usingDirective())
				continue
			}
			if (word === 'struct') member = this.struct()
			else if (word === 'enum') member = this.enum()
			else if (word === 'type' && this.isName(1)) member = this.valueType()
			else if (word === 'event') member = this.event()
			else if (word === 'function' && this.peek(1) !== '(') member = this.function()
			else if (word === 'constructor' || word === 'modifier') member = this.function()
			else if ((word === 'fallback' || word === 'receive') && this.peek(1) === '(') member = this.function()
			else if (this.isErrorDefinition()) member = this.error()
			else member = this.stateVariable()
			member.owner = node
			node.members.push(member)
		}
		return node
	}
	struct() {
		const pos = this.pos()
		this.expect('struct')
		const name = this.name()
		this.expect('{')
		const fields = []
		while (!this.accept('}')) {
			const type = this.type()
			fields.push({ type, name: this.name() })
			this.expect(';')
		}
		return { t: 'Struct', pos, name, fields }
	}
	enum() {
		const pos = this.pos()
		this.expect('enum')
		const name = this.name()
		this.expect('{')
		const values = []
		while (!this.accept('}')) {
			values.push(this.name())
			if (!this.is('}')) this.expect(',')
		}
		return { t: 'Enum', pos, name, values }
	}
	valueType() {
		const pos = this.pos()
		this.expect('type')
		const name = this.name()
		this.expect('is')
		const underlying = this.type()
		this.expect(';')
		return { t: 'ValueType', pos, name, underlying }
	}
	event() {
		const pos = this.pos()
		const doc = this.doc()
		this.expect('event')
		const name = this.name()
		const params = this.parameters()
		const anonymous = this.accept('anonymous')
		this.expect(';')
		return { t: 'Event', pos, doc, name, params, anonymous }
	}
	error() {
		const pos = this.pos()
		const doc = this.doc()
		this.expect('error')
		const name = this.name()
		const params = this.parameters()
		this.expect(';')
		return { t: 'Error', pos, doc, name, params }
	}
	parameters() {
		/** @type {Node[]} */
		const params = []
		this.expect('(')
		while (!this.accept(')')) {
			const pos = this.pos()
			const type = this.type()
			let indexed = false
			let location
			for (;;) {
				const word = /** @type {string} */ (this.texts[this.i])
				if (word === 'indexed') indexed = true
				else if (LOCATIONS.has(word)) location = word
				else break
				this.i++
			}
			params.push({ t: 'Param', pos, type, indexed, location, name: this.isName() ? this.name() : '' })
			if (!this.is(')')) this.expect(',')
		}
		return params
	}
	/** Skips a bracketed region and remembers it for `parseSpan`. @returns {[number, number]} */
	span() {
		const start = this.i
		this.i = this.skipBalanced(start)
		return [start, this.i]
	}
	function() {
		const pos = this.pos()
		const doc = this.doc()
		const word = /** @type {string} */ (this.texts[this.i++])
		/** @type {Node} */
		const node = {
			t: word === 'modifier' ? 'Modifier' : 'Function',
			pos,
			doc,
			kind: word,
			name: '',
			params: [],
			returns: [],
			visibility: undefined,
			mutability: 'nonpayable',
			virtual: false,
			overrides: false,
			modifiers: [],
			body: undefined,
		}
		if (word === 'function' || word === 'modifier') node.name = this.name()
		if (word !== 'modifier' || this.is('(')) node.params = this.parameters()
		for (;;) {
			const text = /** @type {string} */ (this.texts[this.i])
			if (text === ';' || text === '{') break
			if (VISIBILITY.has(text)) {
				node.visibility = text
				this.i++
			} else if (MUTABILITY.has(text)) {
				node.mutability = text
				this.i++
			} else if (text === 'virtual') {
				node.virtual = true
				this.i++
			} else if (text === 'override') {
				node.overrides = true
				this.i++
				if (this.is('(')) this.i = this.skipBalanced(this.i)
			} else if (text === 'returns') {
				this.i++
				node.returns = this.parameters()
			} else if (word !== 'modifier' && this.isName()) {
				const modifier = { pos: this.pos(), path: this.path(), args: undefined }
				if (this.is('(')) modifier.args = /** @type {any} */ (this.span())
				node.modifiers.push(modifier)
			} else this.fail('unexpected token in function header')
		}
		if (!this.accept(';')) node.body = this.span()
		return node
	}
	stateVariable() {
		const pos = this.pos()
		const doc = this.doc()
		const type = this.type()
		/** @type {Node} */
		const node = { t: 'Variable', pos, doc, type, name: '', visibility: 'internal', constant: false, overrides: false }
		for (;;) {
			const text = /** @type {string} */ (this.texts[this.i])
			if (VISIBILITY.has(text)) node.visibility = text
			else if (text === 'constant') node.constant = true
			else if (text === 'override') {
				node.overrides = true
				if (this.peek(1) === '(') {
					this.i = this.skipBalanced(this.i + 1)
					continue
				}
			} else if (text === 'transient' && this.kinds[this.i + 1] === IDENT) node.transient = true
			else if (text !== 'immutable') break
			this.i++
		}
		node.name = this.name()
		if (this.accept('=')) node.value = this.expression()
		this.expect(';')
		return node
	}

	// Types

	/** @returns {Node} */
	type() {
		const pos = this.pos()
		const word = /** @type {string} */ (this.texts[this.i])
		/** @type {Node} */
		let type
		if (word === 'mapping') {
			this.i++
			this.expect('(')
			const key = this.type()
			const keyName = this.isName() ? this.name() : ''
			this.expect('=>')
			const value = this.type()
			const valueName = this.isName() ? this.name() : ''
			this.expect(')')
			type = { t: 'Mapping', pos, key, keyName, value, valueName }
		} else if (word === 'function') {
			this.i++
			const params = this.parameters()
			/** @type {Node} */
			const node = { t: 'FunctionType', pos, params, returns: [], visibility: 'internal', mutability: 'nonpayable' }
			for (;;) {
				const text = /** @type {string} */ (this.texts[this.i])
				if (text === 'internal' || text === 'external') {
					// `function () external internal x` is a state variable: the second word belongs to it.
					if (node.explicit) break
					node.visibility = text
					node.explicit = true
				} else if (MUTABILITY.has(text)) node.mutability = text
				else break
				this.i++
			}
			if (this.accept('returns')) node.returns = this.parameters()
			type = node
		} else if (this.kinds[this.i] === IDENT && isElementary(word)) {
			this.i++
			const payable = word === 'address' && this.accept('payable')
			type = { t: 'Elementary', pos, name: canonicalElementary(word), payable }
		} else type = { t: 'Named', pos, path: this.path() }
		while (this.accept('[')) {
			const length = this.is(']') ? undefined : this.expression()
			this.expect(']')
			type = { t: 'Array', pos, base: type, length }
		}
		return type
	}

	// Statements

	/** @returns {Node} */
	block() {
		const pos = this.pos()
		this.expect('{')
		const body = []
		while (!this.accept('}')) body.push(this.statement())
		return { t: 'Block', pos, body }
	}
	/** @returns {Node} */
	statement() {
		const pos = this.pos()
		const word = this.texts[this.i]
		switch (this.kinds[this.i] === STRING ? undefined : word) {
			case '{':
				return this.block()
			case 'unchecked':
				this.i++
				return this.block()
			case 'if': {
				this.i++
				this.expect('(')
				const test = this.expression()
				this.expect(')')
				const body = [this.statement()]
				if (this.accept('else')) body.push(this.statement())
				return { t: 'If', pos, exprs: [test], body }
			}
			case 'while': {
				this.i++
				this.expect('(')
				const test = this.expression()
				this.expect(')')
				return { t: 'While', pos, exprs: [test], body: [this.statement()] }
			}
			case 'do': {
				this.i++
				const body = [this.statement()]
				this.expect('while')
				this.expect('(')
				const test = this.expression()
				this.expect(')')
				this.expect(';')
				return { t: 'While', pos, exprs: [test], body }
			}
			case 'for': {
				this.i++
				this.expect('(')
				const init = this.accept(';') ? undefined : this.simpleStatement()
				const exprs = []
				if (!this.is(';')) exprs.push(this.expression())
				this.expect(';')
				if (!this.is(')')) exprs.push(this.expression())
				this.expect(')')
				return { t: 'For', pos, init, exprs, body: [this.statement()] }
			}
			case 'continue':
			case 'break':
				this.i++
				this.expect(';')
				return { t: 'Expr', pos, exprs: [] }
			case 'return': {
				this.i++
				const exprs = this.is(';') ? [] : [this.expression()]
				this.expect(';')
				return { t: 'Expr', pos, exprs }
			}
			case 'emit': {
				this.i++
				const call = this.expression()
				this.expect(';')
				return { t: 'Emit', pos, call }
			}
			case 'try':
				return this.tryStatement()
			case 'assembly':
				this.i++
				if (this.kinds[this.i] === STRING) this.i++
				if (this.is('(')) this.i = this.skipBalanced(this.i)
				if (!this.is('{')) this.fail('expected an assembly block')
				this.i = this.skipBalanced(this.i)
				return { t: 'Expr', pos, exprs: [] }
			case '_':
				if (this.peek(1) === ';') {
					this.i += 2
					return { t: 'Expr', pos, exprs: [] }
				}
				return this.simpleStatement()
			case 'revert':
				if (this.isName(1)) {
					this.i++
					const call = this.expression()
					this.expect(';')
					return { t: 'Revert', pos, call }
				}
				return this.simpleStatement()
			default:
				return this.simpleStatement()
		}
	}
	/** @returns {Node} */
	tryStatement() {
		const pos = this.pos()
		this.expect('try')
		const call = this.expression()
		const clauses = [{ params: this.accept('returns') ? this.parameters() : [], body: this.block() }]
		while (this.accept('catch')) {
			if (this.isName()) this.i++
			clauses.push({ params: this.is('(') ? this.parameters() : [], body: this.block() })
		}
		return { t: 'Try', pos, call, clauses }
	}
	/** Whether the statement at the cursor declares a variable: a type followed by a name or data location. */
	startsDeclaration() {
		const word = /** @type {string} */ (this.texts[this.i])
		if (this.kinds[this.i] !== IDENT) return false
		if (word === 'mapping' || word === 'function') return true
		let i = this.i + 1
		if (isElementary(word)) {
			if (word === 'address' && this.texts[i] === 'payable') i++
		} else {
			if (!this.isName()) return false
			while (this.texts[i] === '.' && this.kinds[i + 1] === IDENT) i += 2
		}
		while (this.texts[i] === '[') i = this.skipBalanced(i)
		if (this.kinds[i] !== IDENT) return false
		const next = /** @type {string} */ (this.texts[i])
		return LOCATIONS.has(next) || !KEYWORDS.has(next)
	}
	/** @returns {Node} */
	localVariable() {
		const pos = this.pos()
		const type = this.type()
		if (LOCATIONS.has(/** @type {string} */ (this.texts[this.i]))) this.i++
		return { t: 'Local', pos, type, name: this.name() }
	}
	/** @returns {Node} */
	simpleStatement() {
		const pos = this.pos()
		if (this.startsDeclaration()) {
			const vars = [this.localVariable()]
			const exprs = this.accept('=') ? [this.expression()] : []
			this.expect(';')
			return { t: 'Declare', pos, vars, exprs }
		}
		if (this.is('(')) {
			// `(uint a, , bytes memory b) = …` against the tuple expression `(a, , b) = …`.
			const start = this.i
			this.i++
			while (this.accept(','));
			const declares = this.startsDeclaration()
			this.i = start
			if (declares) {
				this.i++
				const vars = []
				while (!this.accept(')')) {
					if (this.accept(',')) continue
					vars.push(this.localVariable())
				}
				this.expect('=')
				const exprs = [this.expression()]
				this.expect(';')
				return { t: 'Declare', pos, vars, exprs, tuple: true }
			}
		}
		const exprs = [this.expression()]
		this.expect(';')
		return { t: 'Expr', pos, exprs }
	}

	// Expressions

	/** @returns {Node} */
	expression() {
		const left = this.conditional()
		const text = /** @type {string} */ (this.texts[this.i])
		if (this.kinds[this.i] === PUNCT && ASSIGNMENT.has(text)) {
			this.i++
			const right = this.expression()
			return { t: 'Assign', pos: left.pos, op: text, left, right }
		}
		return left
	}
	/** @returns {Node} */
	conditional() {
		const test = this.binary(1)
		if (!this.accept('?')) return test
		const yes = this.expression()
		this.expect(':')
		return { t: 'Conditional', pos: test.pos, test, yes, no: this.expression() }
	}
	/** @param {number} minimum @returns {Node} */
	binary(minimum) {
		let left = this.unary()
		for (;;) {
			const op = /** @type {string} */ (this.texts[this.i])
			const precedence = this.kinds[this.i] === PUNCT ? (BINARY_PRECEDENCE.get(op) ?? 0) : 0
			if (precedence < minimum || precedence === 0) return left
			this.i++
			const right = this.binary(op === '**' ? precedence : precedence + 1)
			left = { t: 'Binary', pos: left.pos, op, left, right }
		}
	}
	/** @returns {Node} */
	unary() {
		const text = /** @type {string} */ (this.texts[this.i])
		const pos = this.pos()
		if (
			(this.kinds[this.i] === PUNCT &&
				(text === '!' || text === '~' || text === '-' || text === '++' || text === '--' || text === '+')) ||
			text === 'delete'
		) {
			this.i++
			return { t: 'Unary', pos, op: text, arg: this.unary() }
		}
		return this.postfix(this.primary())
	}
	/** @returns {Node} */
	primary() {
		const pos = this.pos()
		const text = /** @type {string} */ (this.texts[this.i])
		const kind = this.kinds[this.i]
		if (kind === NUMBER) {
			this.i++
			const unit = UNITS.has(/** @type {string} */ (this.texts[this.i])) ? this.texts[this.i++] : undefined
			return { t: 'Number', pos, text, unit }
		}
		if (kind === STRING) {
			while (this.kinds[this.i] === STRING) this.i++
			return { t: 'String', pos, text }
		}
		if (kind === IDENT) {
			if (text === 'true' || text === 'false') {
				this.i++
				return { t: 'Bool', pos }
			}
			if (text === 'new') {
				this.i++
				return { t: 'New', pos, type: this.type() }
			}
			if (text === 'type' && this.peek(1) === '(') {
				this.i += 2
				const type = this.type()
				this.expect(')')
				return { t: 'TypeInfo', pos, type }
			}
			if (text === 'payable') {
				this.i++
				return { t: 'TypeName', pos, type: { t: 'Elementary', pos, name: 'address', payable: true } }
			}
			if (isElementary(text)) {
				this.i++
				return {
					t: 'TypeName',
					pos,
					type: { t: 'Elementary', pos, name: canonicalElementary(text), payable: false },
				}
			}
			return { t: 'Id', pos, name: this.name() }
		}
		if (text === '(' || text === '[') {
			const close = text === '(' ? ')' : ']'
			this.i++
			/** @type {(Node | undefined)[]} */
			const items = []
			let expectItem = true
			while (!this.is(close)) {
				if (this.accept(',')) {
					if (expectItem) items.push(undefined)
					expectItem = true
				} else {
					if (!expectItem) this.fail('expected a comma')
					items.push(this.expression())
					expectItem = false
				}
			}
			if (expectItem && items.length > 0) items.push(undefined)
			this.i++
			return { t: text === '(' ? 'Tuple' : 'InlineArray', pos, items }
		}
		return this.fail('unexpected token in expression')
	}
	/** @param {Node} node @returns {Node} */
	postfix(node) {
		let left = node
		for (;;) {
			if (this.kinds[this.i] !== PUNCT) return left
			const { pos } = left
			switch (this.texts[this.i]) {
				case '.':
					this.i++
					if (this.kinds[this.i] !== IDENT) this.fail('expected a member name')
					left = { t: 'Member', pos, object: left, name: this.texts[this.i++] }
					break
				case '[': {
					this.i++
					const exprs = []
					let slice = false
					while (!this.accept(']')) {
						if (this.accept(':')) slice = true
						else exprs.push(this.expression())
					}
					left = { t: 'Index', pos, object: left, exprs, slice }
					break
				}
				case '(':
					left = this.call(left)
					break
				case '{': {
					// `f{value: 1}(…)`. Anything else that opens a brace here starts a block.
					if (this.kinds[this.i + 1] !== IDENT || this.peek(2) !== ':') return left
					this.i++
					const exprs = []
					while (!this.accept('}')) {
						this.i++
						this.expect(':')
						exprs.push(this.expression())
						if (!this.is('}')) this.expect(',')
					}
					left = { t: 'Options', pos, object: left, exprs }
					break
				}
				case '++':
				case '--':
					left = { t: 'Unary', pos, op: this.texts[this.i++], arg: left }
					break
				default:
					return left
			}
		}
	}
	/** @param {Node} callee @returns {Node} */
	call(callee) {
		this.expect('(')
		/** @type {Node[]} */
		const args = []
		/** @type {string[] | undefined} */
		let names
		if (this.accept('{')) {
			names = []
			while (!this.accept('}')) {
				names.push(this.name())
				this.expect(':')
				args.push(this.expression())
				if (!this.is('}')) this.expect(',')
			}
			this.expect(')')
		} else {
			while (!this.accept(')')) {
				args.push(this.expression())
				if (!this.is(')')) this.expect(',')
			}
		}
		return { t: 'Call', pos: callee.pos, callee, args, names }
	}
}

/** @param {string} name */
const canonicalElementary = (name) => (name === 'uint' ? 'uint256' : name === 'int' ? 'int256' : name)

/**
 * @typedef {object} Unit
 * @property {string} file
 * @property {import('./lexer.mjs').Tokens} tokens
 * @property {Node[]} decls
 * @property {Node[]} imports
 * @property {Node[]} using
 * @property {string[][]} pragmas
 */

/**
 * Parses the declarations of one source file.
 * @param {string} code
 * @param {string} file
 * @returns {Unit}
 */
export const parse = (code, file) => {
	const tokens = tokenize(code, file)
	const unit = { file, tokens, ...new Parser(tokens).unit() }
	for (const decl of unit.decls) {
		decl.file = file
		for (const member of decl.members ?? []) member.file = file
	}
	return unit
}

/**
 * Parses a body skipped by `parse`. Results are kept on the unit's declaration node by the caller.
 * @param {Unit} unit
 * @param {[number, number]} span
 */
export const parseBody = (unit, span) => new Parser(unit.tokens, span[0]).block()

/**
 * Parses the arguments of a base constructor or modifier invocation.
 * @param {Unit} unit
 * @param {[number, number]} span
 * @returns {Node[]}
 */
export const parseArguments = (unit, span) => new Parser(unit.tokens, span[0]).call({ t: 'Id', pos: 0, name: '' }).args
