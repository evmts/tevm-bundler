/**
 * Which errors and events declared outside a contract belong in its ABI?
 *
 * solc lists every one that code reachable from the contract raises or emits, which normally requires full type
 * checking. This module brackets the answer instead: `sure` follows only calls whose target is certain, `maybe`
 * follows every declaration a name could possibly mean. The true call graph lies between them, so when both
 * produce the same list that list is exact, and when they differ the file goes to solc.
 */
import { Abstain } from './abstain.mjs'
import { ID } from './lex.mjs'

/** @typedef {import('./parse.mjs').Decl} Decl */

/**
 * @typedef {object} Ref a name used in a body
 * @property {string[]} path
 * @property {number} argc argument count, or -1 when the name is mentioned but not called
 * @property {boolean} member the path continues an expression, as in `f().path`
 * @property {'' | 'emit' | 'revert'} how
 * @property {number} at token index of the last path element
 */

/** Members of built-in types. A call to one of these may have nothing to do with a `using` directive. */
const BUILTIN = new Set(
	'push pop call delegatecall staticcall transfer send balance code codehash length selector address concat wrap unwrap encode encodePacked encodeWithSelector encodeWithSignature encodeCall decode min max name creationCode runtimeCode interfaceId'.split(
		' ',
	),
)

export class Reach {
	/** @param {import('./resolve.mjs').Resolver} resolver */
	constructor(resolver) {
		this.r = resolver
		/** @type {Map<Decl, Ref[]>} */
		this.refs = new Map()
		/** @type {Map<Decl, string>} */
		this.keys = new Map()
		/** @type {Set<string> | null} */
		this.outside = null
		/** @type {any[] | null} */
		this.globals = null
	}

	/**
	 * @param {Decl} contract
	 * @returns {Decl[]} errors and events that solc adds to the ABI although the contract does not inherit them
	 */
	foreign(contract) {
		const line = this.r.line(contract)
		const maybe = this.walk(contract, line, false)
		if (maybe.size === 0) return []
		const sure = this.walk(contract, line, true)
		if (sure.size !== maybe.size) {
			const open = [...maybe].filter((d) => !sure.has(d)).map((d) => d.name)
			throw new Abstain('reach', `${contract.name} may use ${open.join(', ')}`)
		}
		return [...maybe]
	}

	/** @param {Decl} contract @param {Decl[]} line @param {boolean} strict */
	walk(contract, line, strict) {
		/** @type {Set<Decl>} */
		const signals = new Set()
		/** @type {Set<Decl>} */
		const seen = new Set()
		/** @type {Decl[]} */
		const queue = []
		const visit = (/** @type {Decl | undefined} */ d) => {
			if (d !== undefined && !seen.has(d)) {
				seen.add(d)
				queue.push(d)
			}
		}
		/** @type {Set<string>} */
		const taken = new Set()
		for (const base of line) {
			visit(this.initializers(base))
			for (const f of base.x.functions) {
				const { fkind, vis } = f.x
				if (fkind === 'constructor') visit(f)
				else if (fkind !== 'function' || vis === 'public' || vis === 'external') {
					const key = this.key(f)
					if (!taken.has(key)) {
						taken.add(key)
						visit(f)
					}
				}
			}
		}
		if (!strict) {
			for (const u of this.usings()) for (const path of u.operators) for (const d of this.r.path(u, path)) visit(d)
		}
		for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
			for (const ref of this.scan(f)) this.follow(ref, f, line, strict, visit, signals)
			for (const m of f.x.mods ?? []) {
				const found =
					line.includes(/** @type {Decl} */ (f.contract)) && m.path.length === 1
						? this.r.inContract(contract, m.path[0])
						: this.r.path(f, m.path)
				visit(found.find((d) => d.k === 'modifier'))
			}
		}
		const own = new Set(line)
		for (const d of signals) if (d.contract !== null && own.has(d.contract)) signals.delete(d)
		return signals
	}

	/**
	 * @param {Ref} ref @param {Decl} from @param {Decl[]} line @param {boolean} strict
	 * @param {(d: Decl | undefined) => void} visit @param {Set<Decl>} signals
	 */
	follow(ref, from, line, strict, visit, signals) {
		const { path, argc, member, how } = ref
		if (strict && argc < 0) return
		const last = /** @type {string} */ (path[path.length - 1])
		const settle = (/** @type {Decl[]} */ candidates, /** @type {boolean} */ certain, bound = 0) => {
			let fit = candidates
			if (argc >= 0) {
				fit = candidates.filter((d) => d.x.params.length === argc + bound)
				if (fit.length > 1) fit = this.byArguments(fit, from, ref, bound)
			}
			if (!strict) for (const d of fit) visit(d)
			else if (certain && fit.length === 1) visit(fit[0])
		}

		if (!member) {
			const found = path[0] === 'super' ? [] : this.r.path(from, path)
			const named = found.filter((d) => d.k === (how === 'emit' ? 'event' : 'error'))
			if (named.length > 0 && (argc >= 0 || !strict)) {
				const fit = how === 'emit' ? named.filter((d) => d.x.params.length === argc) : named
				if (!strict) for (const d of named) signals.add(d)
				else if (fit.length === 1) signals.add(/** @type {Decl} */ (fit[0]))
				return
			}
			if (how !== '') throw new Abstain('name', path.join('.'))

			if (path[0] === 'super') {
				const at = line.indexOf(/** @type {Decl} */ (from.contract))
				settle(this.overloads(line.slice(at + 1), last), at !== -1)
				return
			}
			if (path.length === 1) {
				const inside = from.contract !== null && found.some((d) => d.contract !== null)
				if (!inside)
					settle(
						found.filter((d) => d.k === 'function'),
						!this.pointers(from),
					)
				else {
					const visible = this.overloads(this.r.line(/** @type {Decl} */ (from.contract)), last, from.contract)
					const derived = line.includes(/** @type {Decl} */ (from.contract))
					settle(derived ? visible.map((d) => this.override(d, line)) : visible, !this.pointers(from))
				}
				return
			}
			const owner = this.r.path(from, path.slice(0, -1))
			const first = owner[0]
			if (owner.length === 1 && first !== undefined && (first.k === 'contract' || first.k === 'module')) {
				if (first.k === 'module')
					settle(
						found.filter((d) => d.k === 'function'),
						true,
					)
				else {
					// Calling a public library function from outside is a delegate call, which leaves the call graph.
					const crossing = first.x.kind === 'library' && first !== from.contract
					settle(
						this.overloads(this.r.line(first), last).filter((d) => !crossing || d.x.vis === 'internal'),
						true,
					)
				}
				return
			}
			if (owner.length === 1 && first !== undefined && (first.k === 'udvt' || first.k === 'enum')) return
		}
		const attached = this.attached(from, last)
		if (attached.length === 0) return
		const type = this.chain(from, ref.at - 1)
		// A struct converts to nothing else, so its type says for certain which functions are attached to it.
		if (type?.startsWith('struct '))
			settle(
				attached.filter((d) => d.x.params.length > 0 && this.r.shape(d.x.params[0].type, d).internal === type),
				true,
				1,
			)
		else settle(attached, attached.length === 1 && !BUILTIN.has(last) && !this.externallyCallable().has(last), 1)
	}

	/**
	 * Narrows overloads by arguments that are plain names of struct type, or arrays of structs. Structs convert to
	 * nothing else, so a mismatch rules a candidate out for certain.
	 * @param {Decl[]} candidates @param {Decl} from @param {Ref} ref @param {number} bound
	 */
	byArguments(candidates, from, ref, bound) {
		const t = from.file.tokens
		let i = ref.at + 2
		const close = /** @type {number} */ (t.match[ref.at + 1])
		if (t.kind[i] === 123) return candidates
		let fit = candidates
		for (let n = bound; i < close; n++) {
			const start = i
			while (i < close && t.kind[i] !== 44) i = t.match[i] > i ? t.match[i] + 1 : i + 1
			const type = this.chain(from, i, start)
			if (type?.startsWith('struct ')) fit = fit.filter((d) => this.r.shape(d.x.params[n].type, d).internal === type)
			i++
		}
		return fit
	}

	/**
	 * Declared type of the expression that ends before token `end`, for chains of names and indices that start at a
	 * parameter or state variable. Anything else is null.
	 * @param {Decl} from @param {number} end @param {number} [start] where the chain has to begin @returns {string | null}
	 */
	chain(from, end, start) {
		const t = from.file.tokens
		/** @type {(string | null)[]} names, with null for an index */
		const steps = []
		let i = end - 1
		for (; ; i--) {
			while (t.kind[i] === 93) {
				i = t.match[i] - 1
				steps.push(null)
			}
			if (t.kind[i] !== ID) return null
			steps.push(t.src.slice(t.start[i], t.end[i]))
			if (t.kind[i - 1] !== 46) break
			i--
		}
		if (start !== undefined && start !== i) return null
		const name = /** @type {string} */ (steps.pop())
		const own = [...(from.x.params ?? []), ...(from.x.returns ?? [])].find((p) => p.name === name)
		const found = own === undefined ? this.r.lookup(from, name) : []
		// A local variable of the same name would hide the declaration found here.
		if (
			own === undefined &&
			(found.length !== 1 || /** @type {Decl} */ (found[0]).k !== 'var' || this.declares(from, name))
		)
			return null
		let at = own === undefined ? /** @type {Decl} */ (found[0]) : from
		let type = own === undefined ? at.x.type : own.type
		while (steps.length > 0) {
			const step = steps.pop()
			if (step === null) {
				if (type.t !== 'map' && type.t !== 'arr') return null
				type = type.t === 'map' ? type.val : type.base
			} else {
				if (type.t !== 'user') return null
				const d = this.r.typeDecl(at, type.path)
				const member = d.k === 'struct' ? d.x.members.find((/** @type {any} */ m) => m.name === step) : undefined
				if (member === undefined) return null
				type = member.type
				at = d
			}
		}
		return this.r.shape(type, at).internal
	}

	/** Whether the body declares a local called `name`: a name that directly follows a type or data location. @param {Decl} f @param {string} name */
	declares(f, name) {
		const t = f.file.tokens
		if (!f.x.body) return true
		for (let i = f.x.body[0] + 1; i < f.x.body[1]; i++) {
			// `function () returns (T) name;` is the one declaration whose name follows a parenthesis.
			if (
				t.kind[i] === ID &&
				t.kind[i - 1] === 41 &&
				(t.kind[i + 1] === 59 || t.kind[i + 1] === 61) &&
				t.src.slice(t.start[i], t.end[i]) === name
			)
				return true
			if (
				t.kind[i] === ID &&
				(t.kind[i - 1] === ID || t.kind[i - 1] === 93) &&
				t.src.slice(t.start[i], t.end[i]) === name
			) {
				const before = t.src.slice(t.start[i - 1], t.end[i - 1])
				if (before !== 'return' && before !== 'emit' && before !== 'delete' && before !== 'else') return true
			}
		}
		return false
	}

	/** Functions named `name` that can be called internally, one per signature, most derived first. @param {Decl[]} line @param {string} name @param {Decl | null} [self] */
	overloads(line, name, self) {
		/** @type {Map<string, Decl>} */
		const out = new Map()
		for (const base of line) {
			for (const d of base.x.members.get(name) ?? []) {
				if (d.k !== 'function' || d.x.vis === 'external' || (d.x.vis === 'private' && base !== (self ?? base))) continue
				const key = this.key(d)
				if (!out.has(key)) out.set(key, d)
			}
		}
		return [...out.values()]
	}

	/** The definition that a virtual call reaches in the most derived contract. @param {Decl} d @param {Decl[]} line */
	override(d, line) {
		if (d.x.vis === 'private') return d
		const key = this.key(d)
		for (const base of line) {
			for (const e of base.x.members.get(d.name) ?? [])
				if (e.k === 'function' && e.x.vis !== 'private' && this.key(e) === key) return e
		}
		return d
	}

	/** Name and parameter types, which is what makes two functions the same one. @param {Decl} d */
	key(d) {
		let key = this.keys.get(d)
		if (key === undefined) {
			key = `${d.x.fkind}:${d.name}(${d.x.params.map((/** @type {import('./parse.mjs').Param} */ p) => this.r.shape(p.type, d).internal).join(',')})`
			this.keys.set(d, key)
		}
		return key
	}

	/** Functions named `name` that a `using` directive could attach where `from` is declared. @param {Decl} from @param {string} name */
	attached(from, name) {
		/** @type {Set<Decl>} */
		const out = new Set()
		const collect = (/** @type {any[]} */ usings) => {
			for (const u of usings) {
				for (const path of u.libs) {
					for (const lib of this.r.path({ file: u.file, contract: u.contract }, path)) {
						if (lib.k !== 'contract') continue
						for (const d of lib.x.members.get(name) ?? [])
							if (d.k === 'function' && (d.x.vis === 'internal' || lib === from.contract)) out.add(d)
					}
				}
				for (const path of u.functions) {
					if (path[path.length - 1] !== name) continue
					for (const d of this.r.path({ file: u.file, contract: u.contract }, path)) if (d.k === 'function') out.add(d)
				}
			}
		}
		if (from.contract !== null) collect(from.contract.x.usings)
		collect(from.file.usings)
		if (this.globals === null) this.globals = this.usings().filter((u) => u.global)
		collect(this.globals)
		return [...out]
	}

	/** @returns {any[]} */
	usings() {
		const out = []
		for (const file of this.r.files.values()) {
			out.push(...file.usings)
			for (const c of file.contracts) out.push(...c.x.usings)
		}
		return out
	}

	/** Every name that a call on some contract instance or struct member in this graph could mean. */
	externallyCallable() {
		if (this.outside !== null) return this.outside
		const names = new Set()
		for (const file of this.r.files.values()) {
			for (const list of file.symbols.values())
				for (const d of list) if (d.k === 'struct') for (const m of d.x.members) names.add(m.name)
			for (const c of file.contracts) {
				for (const f of c.x.functions)
					if (c.x.kind !== 'library' && (f.x.vis === 'external' || f.x.vis === 'public')) names.add(f.name)
				for (const v of c.x.vars) if (v.x.vis === 'public') names.add(v.name)
				for (const list of c.x.members.values())
					for (const d of list)
						if (d.k === 'struct') for (const m of d.x.members) if (m.type.t === 'fn') names.add(m.name)
			}
		}
		this.outside = names
		return names
	}

	/** Whether `f` handles internal function pointers, which could shadow a function name. @param {Decl} f */
	pointers(f) {
		return (
			this.scan(f).some((r) => r.path[0] === 'function') ||
			(f.x.params ?? []).some((/** @type {any} */ p) => p.type.t === 'fn')
		)
	}

	/** State variable initializers and base constructor arguments of one contract, as a pseudo function. @param {Decl} c @returns {Decl | undefined} */
	initializers(c) {
		if (c.x.initializers === undefined) {
			const ranges = [
				...c.x.vars
					.filter((/** @type {Decl} */ v) => !v.x.constant && v.x.init !== null)
					.map((/** @type {Decl} */ v) => v.x.init),
				...c.x.bases.map((/** @type {any} */ b) => b.args).filter(Boolean),
			]
			c.x.initializers =
				ranges.length === 0
					? null
					: { k: 'function', name: '', file: c.file, contract: c, pos: c.pos, x: { fkind: 'init', params: [], ranges } }
		}
		return c.x.initializers ?? undefined
	}

	/** @param {Decl} d @returns {Ref[]} */
	scan(d) {
		const memo = this.refs.get(d)
		if (memo !== undefined) return memo
		/** @type {Ref[]} */
		const refs = []
		this.refs.set(d, refs)
		const t = d.file.tokens
		const ranges = d.x.ranges ?? [d.x.body, ...(d.x.mods ?? []).map((/** @type {any} */ m) => m.args)].filter(Boolean)
		for (const [from, to] of ranges) {
			for (let i = from; i < to; ) {
				if (t.kind[i] !== ID) {
					i++
					continue
				}
				let word = t.src.slice(t.start[i], t.end[i])
				/** @type {Ref['how']} */
				let how = ''
				if (word === 'assembly') {
					// Inline assembly cannot call a Solidity function or name an error.
					while (t.kind[i] !== 123) i++
					i = t.match[i] + 1
					continue
				}
				if ((word === 'emit' || word === 'revert') && t.kind[i + 1] === ID) {
					how = word
					i++
					word = t.src.slice(t.start[i], t.end[i])
				} else if (word === 'new' || word === 'return' || word === 'else' || word === 'try' || word === 'delete') {
					if (word === 'new') {
						i++
						while (t.kind[i + 1] === 46) i += 2
					}
					i++
					continue
				}
				const member = t.kind[i - 1] === 46
				const path = [word]
				i++
				while (t.kind[i] === 46 && t.kind[i + 1] === ID) {
					path.push(t.src.slice(t.start[i + 1], t.end[i + 1]))
					i += 2
				}
				refs.push({ path, argc: t.kind[i] === 40 ? countArguments(t, i) : -1, member, how, at: i - 1 })
			}
		}
		return refs
	}
}

/** @param {import('./lex.mjs').Tokens} t @param {number} open */
const countArguments = (t, open) => {
	let from = open + 1
	let to = /** @type {number} */ (t.match[open])
	if (from === to) return 0
	if (t.kind[from] === 123 && t.match[from] === to - 1) {
		from++
		to--
		if (from === to) return 0
	}
	let commas = 0
	for (let i = from; i < to; i++) {
		const k = t.kind[i]
		if (k === 44) commas++
		else if (k === 40 || k === 91 || k === 123) i = /** @type {number} */ (t.match[i])
	}
	return commas + 1
}
