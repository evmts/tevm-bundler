/**
 * Name lookup, inheritance order and type resolution over one import graph.
 */
import { Abstain } from './abstain.mjs'
import { ID, NUM } from './lex.mjs'

/** @typedef {import('./parse.mjs').Decl} Decl */
/** @typedef {import('./parse.mjs').Type} Type */

/**
 * @typedef {object} Shape a type as the ABI sees it
 * @property {string} abi `type` field
 * @property {string} internal `internalType` field
 * @property {string} sig canonical text inside a function signature
 * @property {string} lib text inside a library function signature, where types keep their names
 * @property {{ name: string, shape: Shape }[]} [components]
 * @property {boolean} [mapping] contains or is a mapping, so it can only live in storage
 */

const TYPES = new Set(['contract', 'struct', 'enum', 'udvt'])

export class Resolver {
	/** @param {{ files: Map<string, any>, entry: any }} graph */
	constructor(graph) {
		this.files = graph.files
		this.entry = graph.entry
		/** @type {Map<Decl, Decl[]>} */
		this.lines = new Map()
		/** @type {Map<Decl, Shape>} */
		this.shapes = new Map()
		/** @type {Map<any, Map<string, Decl[]>>} per file: name to declarations */
		this.scopes = new Map()
	}

	/**
	 * Declarations named `name` at file level, following plain and named imports.
	 * @param {any} file @param {string} name @param {Set<string>} [seen] @returns {Decl[]}
	 */
	inFile(file, name, seen) {
		let memo = this.scopes.get(file)
		if (memo === undefined) this.scopes.set(file, (memo = new Map()))
		const hit = memo.get(name)
		if (hit !== undefined) return hit
		const visited = seen ?? new Set()
		const key = `${file.order}|${name}`
		if (visited.has(key)) return []
		visited.add(key)
		/** @type {Decl[]} */
		const found = [...(file.symbols.get(name) ?? [])]
		const push = (/** @type {Decl[]} */ list) => {
			for (const d of list) if (!found.includes(d)) found.push(d)
		}
		for (const directive of file.imports) {
			const target = this.files.get(directive.target)
			if (directive.alias !== null) {
				if (directive.alias === name) found.push({ k: 'module', name, file: target, contract: null, pos: 0 })
			} else if (directive.names === null) push(this.inFile(target, name, visited))
			else for (const { from, to } of directive.names) if (to === name) push(this.inFile(target, from, visited))
		}
		// A nested lookup may have been cut short by an import cycle, so only the outermost result is kept.
		if (seen === undefined) memo.set(name, found)
		return found
	}

	/** @param {Decl} contract @param {string} name @returns {Decl[]} */
	inContract(contract, name) {
		/** @type {Decl[]} */
		const found = []
		for (const base of this.line(contract)) {
			for (const d of base.x.members.get(name) ?? []) {
				if (base === contract || !((d.k === 'function' || d.k === 'var') && d.x.vis === 'private')) found.push(d)
			}
		}
		return found
	}

	/** @param {{ file: any, contract: Decl | null }} at @param {string} name @returns {Decl[]} */
	lookup(at, name) {
		if (at.contract !== null) {
			const own = this.inContract(at.contract, name)
			if (own.length > 0) return own
			if (at.contract.name === name) return [at.contract]
		}
		return this.inFile(at.file, name)
	}

	/** Declarations that a dotted path denotes, or [] @param {{ file: any, contract: Decl | null }} at @param {readonly string[]} path @returns {Decl[]} */
	path(at, path) {
		let found = this.lookup(at, /** @type {string} */ (path[0]))
		for (let i = 1; i < path.length; i++) {
			const name = /** @type {string} */ (path[i])
			const owner = found[0]
			if (owner === undefined || found.length > 1) return []
			if (owner.k === 'module') found = this.inFile(owner.file, name)
			else if (owner.k === 'contract') found = this.inContract(owner, name)
			else return []
		}
		return found
	}

	/** @param {{ file: any, contract: Decl | null }} at @param {readonly string[]} path @returns {Decl} */
	typeDecl(at, path) {
		const found = this.path(at, path).filter((d) => TYPES.has(d.k))
		if (found.length !== 1) throw new Abstain('name', path.join('.'))
		return /** @type {Decl} */ (found[0])
	}

	/**
	 * C3 linearization, most derived first.
	 * @param {Decl} contract @returns {Decl[]}
	 */
	line(contract) {
		const memo = this.lines.get(contract)
		if (memo !== undefined) {
			if (memo.length === 0) throw new Abstain('inheritance', `cycle through ${contract.name}`)
			return memo
		}
		this.lines.set(contract, [])
		const bases = this.bases(contract)
		/** @type {Decl[][]} */
		const lists = bases.map((b) => [...this.line(b)])
		lists.push([...bases])
		const out = [contract]
		for (;;) {
			const live = lists.filter((l) => l.length > 0)
			if (live.length === 0) break
			const next = live.map((l) => /** @type {Decl} */ (l[0])).find((c) => !live.some((l) => l.indexOf(c) > 0))
			if (next === undefined) throw new Abstain('inheritance', `no linear order for ${contract.name}`)
			out.push(next)
			for (const l of live) if (l[0] === next) l.shift()
		}
		this.lines.set(contract, out)
		return out
	}

	/** Direct bases, the most derived one first. @param {Decl} contract @returns {Decl[]} */
	bases(contract) {
		return contract.x.bases
			.map((/** @type {{ path: string[] }} */ b) => {
				const found =
					b.path.length === 1
						? this.inFile(contract.file, /** @type {string} */ (b.path[0]))
						: this.path({ file: contract.file, contract: null }, b.path)
				if (found.length !== 1 || /** @type {Decl} */ (found[0]).k !== 'contract')
					throw new Abstain('name', b.path.join('.'))
				return found[0]
			})
			.reverse()
	}

	/** @param {Type} type @param {{ file: any, contract: Decl | null }} at @returns {Shape} */
	shape(type, at) {
		switch (type.t) {
			case 'el':
				return { abi: type.n, internal: type.payable ? 'address payable' : type.n, sig: type.n, lib: type.n }
			case 'arr': {
				const base = this.shape(type.base, at)
				const size = type.size === null ? '[]' : `[${this.constant(type.size, at)}]`
				return {
					abi: base.abi + size,
					internal: base.internal + size,
					sig: base.sig + size,
					lib: base.lib + size,
					...(base.components ? { components: base.components } : {}),
					...(base.mapping ? { mapping: true } : {}),
				}
			}
			case 'map': {
				const key = this.shape(type.key, at)
				const val = this.shape(type.val, at)
				const text = `mapping(${key.lib} => ${val.lib})`
				return { abi: text, internal: text, sig: text, lib: text, mapping: true }
			}
			case 'fn': {
				const list = (/** @type {import('./parse.mjs').Param[]} */ ps) =>
					ps.map((p) => this.shape(p.type, at).internal).join(',')
				const mut = type.mut === 'nonpayable' ? '' : ` ${type.mut}`
				const vis = type.vis === 'external' ? ' external' : ''
				const returns = type.returns.length > 0 ? ` returns (${list(type.returns)})` : ''
				return {
					abi: 'function',
					internal: `function (${list(type.params)})${mut}${vis}${returns}`,
					sig: 'function',
					lib: 'function',
				}
			}
			case 'user':
				return this.declShape(this.typeDecl(at, type.path))
		}
	}

	/** @param {Decl} d @returns {Shape} */
	declShape(d) {
		const memo = this.shapes.get(d)
		if (memo !== undefined) return memo
		const name = d.contract === null ? d.name : `${d.contract.name}.${d.name}`
		/** @type {Shape} */
		let shape
		if (d.k === 'enum') shape = { abi: 'uint8', internal: `enum ${name}`, sig: 'uint8', lib: name }
		else if (d.k === 'contract') shape = { abi: 'address', internal: `contract ${name}`, sig: 'address', lib: name }
		else if (d.k === 'udvt') {
			const under = this.shape(d.x.type, d)
			shape = { abi: under.abi, internal: name, sig: under.sig, lib: under.sig }
		} else {
			// Registered before its members so that a recursive struct is noticed instead of looping.
			shape = { abi: 'tuple', internal: `struct ${name}`, sig: '', lib: name, components: [] }
			this.shapes.set(d, shape)
			/** @type {{ name: string, shape: Shape }[]} */
			const components = []
			for (const m of d.x.members) {
				const s = this.shape(m.type, d)
				if (s.mapping || s.sig === '' || s.sig.startsWith('[')) shape.mapping = true
				components.push({ name: m.name, shape: s })
			}
			shape.components = components
			shape.sig = `(${components.map((c) => c.shape.sig).join(',')})`
		}
		this.shapes.set(d, shape)
		return shape
	}

	/**
	 * Integer constant expressions, which Solidity allows as array lengths. Anything inexact abstains.
	 * @param {[number, number]} range @param {{ file: any, contract: Decl | null }} at @param {number} [depth] @returns {bigint}
	 */
	constant(range, at, depth = 0) {
		if (depth > 32) throw new Abstain('constant', 'too deep')
		const t = at.file.tokens
		let i = range[0]
		const end = range[1]
		const peek = () => (i < end ? t.kind[i] : 0)
		const text = () => t.src.slice(t.start[i], t.end[i])
		const twice = (/** @type {number} */ c) =>
			peek() === c && i + 1 < end && t.kind[i + 1] === c && t.end[i] === t.start[i + 1]
		/** @returns {bigint} */
		const unary = () => {
			if (peek() === 45) {
				i++
				return -unary()
			}
			return power()
		}
		const power = () => {
			const base = primary()
			if (!twice(42)) return base
			i += 2
			const exponent = unary()
			if (exponent < 0n || exponent > 512n) throw new Abstain('constant', 'exponent')
			return base ** exponent
		}
		/** @returns {bigint} */
		const primary = () => {
			const k = peek()
			if (k === 40) {
				i++
				const v = sum()
				if (peek() !== 41) throw new Abstain('constant', 'bracket')
				i++
				return v
			}
			if (k === NUM) {
				const digits = text().replace(/_/g, '')
				if (!/^(?:0x[0-9a-fA-F]+|\d+)$/.test(digits)) throw new Abstain('constant', digits)
				i++
				if (peek() === ID) throw new Abstain('constant', 'unit')
				return BigInt(digits)
			}
			if (k !== ID) throw new Abstain('constant', 'operator')
			const path = [text()]
			i++
			while (peek() === 46 && t.kind[i + 1] === ID) {
				i++
				path.push(text())
				i++
			}
			const found = this.path(at, path)
			const d = found[0]
			if (found.length !== 1 || d === undefined || d.k !== 'var' || !d.x.constant || d.x.init === null)
				throw new Abstain('constant', path.join('.'))
			return this.constant(d.x.init, d, depth + 1)
		}
		const product = () => {
			let v = unary()
			for (;;) {
				const k = peek()
				if (k !== 42 && k !== 47 && k !== 37) return v
				i++
				const w = unary()
				if (k === 42) v *= w
				else {
					// Literal division is rational in Solidity, so only an exact quotient is safe to use here.
					if (w === 0n || (k === 47 && v % w !== 0n)) throw new Abstain('constant', 'division')
					v = k === 47 ? v / w : v % w
				}
			}
		}
		const sum = () => {
			let v = product()
			for (;;) {
				const k = peek()
				if (k !== 43 && k !== 45) return v
				i++
				const w = product()
				v = k === 43 ? v + w : v - w
			}
		}
		const shift = () => {
			let v = sum()
			while (twice(60) || twice(62)) {
				const left = peek() === 60
				i += 2
				const w = sum()
				if (w < 0n || w > 512n) throw new Abstain('constant', 'shift')
				v = left ? v << w : v >> w
			}
			return v
		}
		const v = shift()
		if (i !== end) throw new Abstain('constant', 'trailing tokens')
		return v
	}
}
