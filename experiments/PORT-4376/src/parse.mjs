/**
 * Declaration-level Solidity parser.
 *
 * It reads everything that can influence an ABI (imports, types, signatures, state variables, inheritance,
 * `using`) and records the token range of function bodies and initializers without looking inside them.
 * Syntax it does not recognise raises {@link Abstain}.
 */
import { Abstain } from './abstain.mjs'
import { EOF, ID, lex, STR } from './lex.mjs'

const LP = 40
const RP = 41
const LB = 91
const RB = 93
const LC = 123
const RC = 125
const SEMI = 59
const COMMA = 44
const DOT = 46
const EQ = 61
const GT = 62
const STAR = 42

const ELEMENTARY =
	/^(?:address|bool|string|bytes(?:[1-9]|[12]\d|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?)$/
/** Keywords that would otherwise pass as identifiers and hide a construct this parser does not model. */
const UNMODELLED = /^(?:var|fixed|ufixed|u?fixed\d+x\d+|byte|virtual|override|assembly|if|for|while|return|new|delete)$/

/**
 * @typedef {{ t: 'el', n: string, payable?: boolean }} ElementaryType
 * @typedef {{ t: 'user', path: string[] }} UserType
 * @typedef {{ t: 'map', key: Type, val: Type, keyName: string, valName: string }} MappingType
 * @typedef {{ t: 'arr', base: Type, size: [number, number] | null }} ArrayType
 * @typedef {{ t: 'fn', params: Param[], returns: Param[], vis: string, mut: string }} FunctionTypeNode
 * @typedef {ElementaryType | UserType | MappingType | ArrayType | FunctionTypeNode} Type
 * @typedef {{ type: Type, name: string, indexed: boolean, loc: string }} Param
 * @typedef {{ path: string[], args: [number, number] | null }} Invocation
 */

/**
 * One parsed declaration. `k` selects which optional fields exist.
 * @typedef {object} Decl
 * @property {'contract' | 'struct' | 'enum' | 'udvt' | 'event' | 'error' | 'function' | 'var' | 'modifier' | 'module'} k
 * @property {string} name
 * @property {any} file
 * @property {Decl | null} contract enclosing contract
 * @property {number} pos source offset, used for solc's declaration order
 * @property {string} [doc]
 * @property {any} [x] everything specific to `k`
 */

class Parser {
	/** @param {any} file */
	constructor(file) {
		this.file = file
		const t = lex(file.src)
		this.t = t
		this.kind = t.kind
		this.i = 0
	}

	text(i = this.i) {
		return this.t.src.slice(this.t.start[i], this.t.end[i])
	}

	/** @param {string} what @returns {never} */
	fail(what) {
		const before = this.t.src.slice(0, this.t.start[this.i])
		throw new Abstain('syntax', `${what} at line ${before.split('\n').length}`)
	}

	/** @param {number} k */
	eat(k) {
		if (this.kind[this.i] !== k) return false
		this.i++
		return true
	}

	/** @param {number} k */
	need(k) {
		if (this.kind[this.i++] !== k) {
			this.i--
			this.fail(`expected '${String.fromCharCode(k)}'`)
		}
	}

	/** @param {string} word */
	word(word) {
		if (this.kind[this.i] !== ID || this.text() !== word) return false
		this.i++
		return true
	}

	ident() {
		if (this.kind[this.i] !== ID) this.fail('expected a name')
		return this.text(this.i++)
	}

	path() {
		const path = [this.ident()]
		while (this.kind[this.i] === DOT && this.kind[this.i + 1] === ID) {
			this.i++
			path.push(this.ident())
		}
		return path
	}

	/** Consumes a bracketed group and returns the token range strictly inside it. @param {number} k @returns {[number, number]} */
	group(k) {
		if (this.kind[this.i] !== k) this.fail(`expected '${String.fromCharCode(k)}'`)
		const from = this.i + 1
		const to = /** @type {number} */ (this.t.match[this.i])
		this.i = to + 1
		return [from, to]
	}

	/** Skips to the first token of kind `k` outside any bracket. @param {number} k @returns {[number, number]} */
	until(k) {
		const from = this.i
		while (this.kind[this.i] !== k) {
			const c = this.kind[this.i]
			if (c === EOF || c === RP || c === RB || c === RC) this.fail(`expected '${String.fromCharCode(k)}'`)
			this.i = c === LP || c === LB || c === LC ? /** @type {number} */ (this.t.match[this.i]) + 1 : this.i + 1
		}
		const to = this.i
		this.i++
		return [from, to]
	}

	/** @param {Decl['k']} k @param {number} at @param {Decl | null} contract @param {string} name @param {any} x @returns {Decl} */
	decl(k, at, contract, name, x) {
		return {
			k,
			name,
			file: this.file,
			contract,
			pos: /** @type {number} */ (this.t.start[at]),
			doc: this.t.docs.get(at),
			x,
		}
	}

	/* ------------------------------------------------------------------ types */

	/** @returns {Type} */
	type() {
		/** @type {Type} */
		let type
		const word = this.text()
		if (this.kind[this.i] !== ID) this.fail('expected a type')
		if (word === 'mapping') {
			this.i++
			this.need(LP)
			const key = this.type()
			const keyName = this.kind[this.i] === ID ? this.ident() : ''
			this.need(EQ)
			this.need(GT)
			const val = this.type()
			const valName = this.kind[this.i] === ID ? this.ident() : ''
			this.need(RP)
			type = { t: 'map', key, val, keyName, valName }
		} else if (word === 'function') {
			this.i++
			const params = this.params()
			let vis = 'internal'
			let mut = 'nonpayable'
			for (;;) {
				if (this.word('external')) vis = 'external'
				else if (this.word('internal')) vis = 'internal'
				else if (this.word('pure')) mut = 'pure'
				else if (this.word('view')) mut = 'view'
				else if (this.word('payable')) mut = 'payable'
				else break
			}
			const returns = this.word('returns') ? this.params() : []
			type = { t: 'fn', params, returns, vis, mut }
		} else if (ELEMENTARY.test(word)) {
			this.i++
			type = { t: 'el', n: word === 'uint' ? 'uint256' : word === 'int' ? 'int256' : word }
			if (word === 'address' && this.word('payable')) type.payable = true
		} else {
			if (UNMODELLED.test(word)) this.fail(`unmodelled '${word}'`)
			type = { t: 'user', path: this.path() }
		}
		while (this.kind[this.i] === LB) {
			const [from, to] = this.group(LB)
			type = { t: 'arr', base: type, size: from === to ? null : [from, to] }
		}
		return type
	}

	/** @returns {Param[]} */
	params() {
		this.need(LP)
		/** @type {Param[]} */
		const out = []
		if (this.eat(RP)) return out
		do {
			const type = this.type()
			let indexed = false
			let loc = ''
			for (;;) {
				if (this.word('memory')) loc = 'memory'
				else if (this.word('calldata')) loc = 'calldata'
				else if (this.word('storage')) loc = 'storage'
				else if (this.word('indexed')) indexed = true
				else break
			}
			out.push({ type, name: this.kind[this.i] === ID ? this.ident() : '', indexed, loc })
		} while (this.eat(COMMA))
		this.need(RP)
		return out
	}

	/* ----------------------------------------------------------- declarations */

	/** @param {Decl | null} contract */
	struct(contract) {
		const at = this.i++
		const name = this.ident()
		this.need(LC)
		/** @type {{ type: Type, name: string }[]} */
		const members = []
		while (!this.eat(RC)) {
			const type = this.type()
			members.push({ type, name: this.ident() })
			this.need(SEMI)
		}
		return this.decl('struct', at, contract, name, { members })
	}

	/** @param {Decl | null} contract */
	enumeration(contract) {
		const at = this.i++
		const name = this.ident()
		this.group(LC)
		return this.decl('enum', at, contract, name, {})
	}

	/** @param {Decl | null} contract */
	valueType(contract) {
		const at = this.i++
		const name = this.ident()
		if (!this.word('is')) this.fail("expected 'is'")
		const type = this.type()
		this.need(SEMI)
		return this.decl('udvt', at, contract, name, { type })
	}

	/** @param {'event' | 'error'} k @param {Decl | null} contract */
	signal(k, contract) {
		const at = this.i++
		const name = this.ident()
		const params = this.params()
		const anonymous = k === 'event' && this.word('anonymous')
		this.need(SEMI)
		return this.decl(k, at, contract, name, { params, anonymous })
	}

	/** @param {Decl | null} contract */
	using(contract) {
		this.i++
		/** @type {{ libs: string[][], functions: string[][], operators: string[][], global: boolean, contract: Decl | null, file: any }} */
		const u = { libs: [], functions: [], operators: [], global: false, contract, file: this.file }
		if (this.eat(LC)) {
			do {
				const path = this.path()
				if (this.word('as')) {
					while (this.kind[this.i] !== COMMA && this.kind[this.i] !== RC) {
						if (this.kind[this.i] === EOF) this.fail('unterminated using')
						this.i++
					}
					u.operators.push(path)
				} else {
					u.functions.push(path)
				}
			} while (this.eat(COMMA))
			this.need(RC)
		} else {
			u.libs.push(this.path())
		}
		if (!this.word('for')) this.fail("expected 'for'")
		if (!this.eat(STAR)) this.type()
		u.global = this.word('global')
		this.need(SEMI)
		return u
	}

	/** @param {Decl | null} contract */
	func(contract) {
		const at = this.i
		const word = this.ident()
		const fkind = word === 'function' ? (contract === null ? 'free' : 'function') : word
		const name = word === 'function' ? this.ident() : word === 'constructor' ? '' : word
		const params = this.params()
		let vis = ''
		let mut = 'nonpayable'
		let virtual = false
		let override = false
		/** @type {Invocation[]} */
		const mods = []
		/** @type {Param[]} */
		let returns = []
		while (this.kind[this.i] === ID) {
			const w = this.text()
			if (w === 'external' || w === 'public' || w === 'internal' || w === 'private') {
				vis = w
				this.i++
			} else if (w === 'pure' || w === 'view' || w === 'payable') {
				mut = w
				this.i++
			} else if (w === 'virtual') {
				virtual = true
				this.i++
			} else if (w === 'override') {
				override = true
				this.i++
				if (this.kind[this.i] === LP) this.group(LP)
			} else if (w === 'returns') {
				this.i++
				returns = this.params()
			} else {
				if (w === 'constant' || w === 'immutable') this.fail(`'${w}' on a function`)
				mods.push({ path: this.path(), args: this.kind[this.i] === LP ? this.group(LP) : null })
			}
		}
		const body = this.eat(SEMI) ? null : this.group(LC)
		if (fkind === 'function' && vis === '') this.fail('function without visibility')
		return this.decl('function', at, contract, name, {
			fkind,
			params,
			returns,
			vis,
			mut,
			virtual,
			override,
			mods,
			body,
		})
	}

	/** @param {Decl} contract */
	modifier(contract) {
		const at = this.i++
		const name = this.ident()
		const params = this.kind[this.i] === LP ? this.params() : []
		while (this.kind[this.i] === ID) {
			if (this.word('virtual')) continue
			if (!this.word('override')) this.fail('unknown modifier attribute')
			if (this.kind[this.i] === LP) this.group(LP)
		}
		const body = this.eat(SEMI) ? null : this.group(LC)
		return this.decl('modifier', at, contract, name, { params, body })
	}

	/** @param {Decl | null} contract */
	variable(contract) {
		const at = this.i
		const type = this.type()
		let vis = 'internal'
		let constant = false
		for (; this.kind[this.i] === ID; this.i++) {
			const w = this.text()
			if (w === 'public' || w === 'private' || w === 'internal') vis = w
			else if (w === 'constant') constant = true
			else if (w === 'override') {
				if (this.kind[this.i + 1] === LP) this.i = /** @type {number} */ (this.t.match[this.i + 1])
			} else if (w !== 'immutable' && w !== 'transient') break
		}
		const name = this.ident()
		/** @type {[number, number] | null} */
		let init = null
		if (this.eat(EQ)) init = this.until(SEMI)
		else this.need(SEMI)
		return this.decl('var', at, contract, name, { type, vis, constant, init })
	}

	contract() {
		const at = this.i
		const abstract = this.word('abstract')
		const kind = this.ident()
		const c = this.decl('contract', at, null, this.ident(), {
			kind,
			abstract,
			bases: /** @type {Invocation[]} */ ([]),
			members: /** @type {Map<string, Decl[]>} */ (new Map()),
			functions: /** @type {Decl[]} */ ([]),
			vars: /** @type {Decl[]} */ ([]),
			signals: /** @type {Decl[]} */ ([]),
			usings: /** @type {any[]} */ ([]),
		})
		while (this.kind[this.i] !== LC) {
			if (this.word('is')) {
				do {
					c.x.bases.push({ path: this.path(), args: this.kind[this.i] === LP ? this.group(LP) : null })
				} while (this.eat(COMMA))
			} else if (this.word('layout')) {
				if (!this.word('at')) this.fail("expected 'at'")
				while (this.kind[this.i] !== LC && !(this.kind[this.i] === ID && this.text() === 'is')) {
					if (this.kind[this.i] === EOF) this.fail('unterminated layout')
					this.i++
				}
			} else this.fail('unknown contract header')
		}
		this.need(LC)
		while (!this.eat(RC)) this.member(c)
		return c
	}

	/** @param {Decl} c */
	member(c) {
		const word = this.kind[this.i] === ID ? this.text() : this.fail('expected a member')
		const next = this.kind[this.i + 1]
		/** @type {Decl} */
		let d
		if (word === 'using') {
			c.x.usings.push(this.using(c))
			return
		}
		if (word === 'function' && next === ID) d = this.func(c)
		else if ((word === 'constructor' || word === 'fallback' || word === 'receive') && next === LP) d = this.func(c)
		else if (word === 'modifier') d = this.modifier(c)
		else if (word === 'struct') d = this.struct(c)
		else if (word === 'enum') d = this.enumeration(c)
		else if (word === 'event') d = this.signal('event', c)
		else if (word === 'error' && next === ID && this.kind[this.i + 2] === LP) d = this.signal('error', c)
		else if (word === 'type' && next === ID) d = this.valueType(c)
		else d = this.variable(c)
		if (d.k === 'function') c.x.functions.push(d)
		else if (d.k === 'var') c.x.vars.push(d)
		else if (d.k === 'event' || d.k === 'error') c.x.signals.push(d)
		if (d.name !== '') add(c.x.members, d.name, d)
	}

	/* ------------------------------------------------------------- file level */

	pragma() {
		const at = ++this.i
		const [from, to] = this.until(SEMI)
		const name = this.text(at)
		const value = this.t.src.slice(this.t.end[from], this.t.start[to]).trim()
		this.file.pragmas.push({ name, value })
	}

	importDirective() {
		this.i++
		/** @type {{ path: string, alias: string | null, names: { from: string, to: string }[] | null }} */
		const d = { path: '', alias: null, names: null }
		if (this.kind[this.i] === STR) {
			d.path = this.string()
			if (this.word('as')) d.alias = this.ident()
		} else if (this.eat(STAR)) {
			if (!this.word('as')) this.fail("expected 'as'")
			d.alias = this.ident()
			if (!this.word('from')) this.fail("expected 'from'")
			d.path = this.string()
		} else {
			this.need(LC)
			d.names = []
			while (!this.eat(RC)) {
				const from = this.ident()
				d.names.push({ from, to: this.word('as') ? this.ident() : from })
				if (this.kind[this.i] !== RC) this.need(COMMA)
			}
			if (!this.word('from')) this.fail("expected 'from'")
			d.path = this.string()
		}
		this.need(SEMI)
		this.file.imports.push(d)
	}

	string() {
		if (this.kind[this.i] !== STR) this.fail('expected a string')
		const raw = this.text(this.i++).slice(1, -1)
		if (raw.includes('\\')) this.fail('escape in an import path')
		return raw
	}

	run() {
		const f = this.file
		while (this.i < this.t.n) {
			const word = this.kind[this.i] === ID ? this.text() : this.fail('expected a declaration')
			const next = this.kind[this.i + 1]
			/** @type {Decl} */
			let d
			if (word === 'pragma') {
				this.pragma()
				continue
			}
			if (word === 'import') {
				this.importDirective()
				continue
			}
			if (word === 'using') {
				f.usings.push(this.using(null))
				continue
			}
			if (word === 'contract' || word === 'interface' || word === 'library' || word === 'abstract') d = this.contract()
			else if (word === 'struct') d = this.struct(null)
			else if (word === 'enum') d = this.enumeration(null)
			else if (word === 'event') d = this.signal('event', null)
			else if (word === 'error' && next === ID) d = this.signal('error', null)
			else if (word === 'type' && next === ID) d = this.valueType(null)
			else if (word === 'function' && next === ID) d = this.func(null)
			else d = this.variable(null)
			if (d.k === 'contract') f.contracts.push(d)
			add(f.symbols, d.name, d)
		}
		return f
	}
}

/** @template T @param {Map<string, T[]>} map @param {string} key @param {T} value */
export const add = (map, key, value) => {
	const list = map.get(key)
	if (list === undefined) map.set(key, [value])
	else list.push(value)
}

/**
 * @param {string} id
 * @param {string} src
 */
export const parse = (id, src) => {
	const file = {
		id,
		src,
		order: 0,
		tokens: /** @type {import('./lex.mjs').Tokens} */ (/** @type {any} */ (null)),
		pragmas: /** @type {{ name: string, value: string }[]} */ ([]),
		imports:
			/** @type {{ path: string, alias: string | null, names: { from: string, to: string }[] | null, target?: any }[]} */ ([]),
		usings: /** @type {any[]} */ ([]),
		symbols: /** @type {Map<string, Decl[]>} */ (new Map()),
		contracts: /** @type {Decl[]} */ ([]),
	}
	const parser = new Parser(file)
	file.tokens = parser.t
	parser.run()
	return file
}
