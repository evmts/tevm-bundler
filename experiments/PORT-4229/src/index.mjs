import path from 'node:path'
import { isIdentifier, lex, parse } from './syntax.mjs'

/**
 * Incremental semantic index over Solidity sources: name resolution, references, override families and ABIs.
 *
 * Facts are derived per file and keyed on the versions of the file's import closure, so an edit recomputes only the
 * files that can observe it. A reference that cannot be resolved is reported as unresolved, never guessed.
 */

const MAGIC = Symbol('magic')
const magic = (member) => ({ [MAGIC]: true, member })
const elem = (name, payable = false) => ({ k: 'elem', name, payable })
const UINT = elem('uint256')
const BOOL = elem('bool')
const BYTES = elem('bytes')
const ADDRESS = elem('address')
const NUMBER = { k: 'lit', kind: 'num' }
const STRING = { k: 'lit', kind: 'str' }
const LOW_LEVEL = { k: 'tuple', items: [BOOL, BYTES] }
const fnType = (returns) => ({ k: 'fn', returns })

const BUILTIN_MEMBERS = {
	msg: { sender: ADDRESS, value: UINT, data: BYTES, sig: elem('bytes4'), gas: UINT },
	tx: { origin: ADDRESS, gasprice: UINT },
	block: {
		coinbase: elem('address', true),
		...Object.fromEntries(
			['number', 'timestamp', 'chainid', 'basefee', 'blobbasefee', 'gaslimit', 'prevrandao', 'difficulty'].map(
				(name) => [name, UINT],
			),
		),
	},
	abi: Object.fromEntries(
		['encode', 'encodePacked', 'encodeWithSelector', 'encodeWithSignature', 'encodeCall'].map((name) => [
			name,
			fnType([BYTES]),
		]),
	),
}
const BUILTIN_FUNCTIONS = {
	keccak256: [elem('bytes32')],
	sha256: [elem('bytes32')],
	ripemd160: [elem('bytes20')],
	ecrecover: [ADDRESS],
	addmod: [UINT],
	mulmod: [UINT],
	blockhash: [elem('bytes32')],
	blobhash: [elem('bytes32')],
	gasleft: [UINT],
	erc7201: [UINT],
	require: [],
	assert: [],
	revert: [],
	selfdestruct: [],
}
const ADDRESS_MEMBERS = {
	balance: UINT,
	code: BYTES,
	codehash: elem('bytes32'),
	call: fnType([LOW_LEVEL]),
	delegatecall: fnType([LOW_LEVEL]),
	staticcall: fnType([LOW_LEVEL]),
	send: fnType([BOOL]),
	transfer: fnType([]),
}
const YUL_SUFFIXES = new Set(['slot', 'offset', 'length', 'address', 'selector'])

const canonicalElement = (name) =>
	({ uint: 'uint256', int: 'int256', byte: 'bytes1', ufixed: 'ufixed128x18', fixed: 'fixed128x18' })[name] ?? name
/** `uint25` reads like a type while `uint256` is being typed. */
const isElementary = (name) => {
	const [, base, size] = /^(u?int|bytes)(\d+)$/.exec(name) ?? []
	if (!base) return true
	return base === 'bytes' ? size >= 1 && size <= 32 : size >= 8 && size <= 256 && size % 8 === 0
}
const user = (decl) => ({ k: 'user', decl })
const meta = (type) => ({ k: 'meta', type })
const tupleOf = (types) => (types.length === 1 ? types[0] : { k: 'tuple', items: types })

const same = (a, b) => {
	if (a === b) return true
	if (!a || !b || a.k !== b.k) return false
	if (a.k === 'elem') return a.name === b.name
	if (a.k === 'user') return a.decl === b.decl
	if (a.k === 'array') return same(a.base, b.base) && a.length === b.length
	if (a.k === 'map') return same(a.key, b.key) && same(a.value, b.value)
	if (a.k === 'fn')
		return a.params?.length === b.params?.length && (a.params ?? []).every((x, i) => same(x, b.params[i]))
	return false
}

/** Default import resolution: longest remapping prefix, then relative, then `node_modules` and `libs`. */
export const createImportResolver = ({ exists, remappings = {}, libs = [] }) => {
	const prefixes = Object.keys(remappings).sort((a, b) => b.length - a.length)
	return (from, request) => {
		for (const prefix of prefixes) {
			if (!request.startsWith(prefix)) continue
			const root = path.resolve(remappings[prefix])
			const target = path.resolve(`${remappings[prefix]}${request.slice(prefix.length)}`)
			return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep) ? target : undefined
		}
		if (request.startsWith('.')) return path.resolve(path.dirname(from), request)
		if (path.isAbsolute(request)) return request
		for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
			const candidate = path.join(dir, 'node_modules', request)
			if (exists(candidate)) return candidate
			if (dir === path.dirname(dir)) break
		}
		return libs.map((lib) => path.resolve(lib, request)).find(exists)
	}
}

export class SolidityIndex {
	#read
	#resolveImport
	#files = new Map()
	#version = 0
	#epoch
	#facts = new Map()

	/** @param {{ read(file: string): string | undefined, resolveImport(from: string, request: string): string | undefined }} host */
	constructor({ read, resolveImport }) {
		this.#read = read
		this.#resolveImport = resolveImport
		this.#newEpoch()
	}

	#newEpoch() {
		this.#epoch = {
			linear: new Map(),
			scopes: new Map(),
			types: new Map(),
			closures: new Map(),
			keys: new Map(),
			families: undefined,
		}
	}

	/** Loads or replaces the text of `file`. Returns false when nothing changed. */
	setFile(file, text) {
		if (this.#files.get(file)?.text === text) return false
		this.#files.set(file, { text, unit: parse(text, file), version: ++this.#version })
		this.#newEpoch()
		return true
	}

	removeFile(file) {
		if (this.#files.delete(file)) this.#newEpoch()
	}

	unit(file) {
		const known = this.#files.get(file)
		if (known) return known.unit
		const text = this.#read(file)
		if (text === undefined) return undefined
		this.#files.set(file, { text, unit: parse(text, file), version: ++this.#version })
		return this.#files.get(file).unit
	}

	text(file) {
		return this.unit(file) && this.#files.get(file).text
	}

	files() {
		return [...this.#files.keys()]
	}

	target(file, directive) {
		return directive.path === undefined ? undefined : this.#resolveImport(file, directive.path)
	}

	/** Every file reachable through imports, including `file` itself. */
	closure(file) {
		const cached = this.#epoch.closures.get(file)
		if (cached) return cached
		const seen = new Set([file])
		for (const current of seen) {
			for (const directive of this.unit(current)?.imports ?? []) {
				const target = this.target(current, directive)
				if (target && this.unit(target)) seen.add(target)
			}
		}
		this.#epoch.closures.set(file, seen)
		return seen
	}

	/** solc remappings that make its import resolution agree with ours for packages and configured prefixes. */
	compilerRemappings(files) {
		const remappings = []
		for (const file of files) {
			for (const directive of this.unit(file)?.imports ?? []) {
				if (!directive.path || directive.path.startsWith('.')) continue
				const target = this.target(file, directive)
				if (target && target !== directive.path) remappings.push(`${file}:${directive.path}=${target}`)
			}
		}
		return remappings
	}

	#fact(kind, file, compute) {
		let key = this.#epoch.keys.get(file)
		if (key === undefined) {
			key = [...this.closure(file)].map((name) => this.#files.get(name)?.version ?? 0).join()
			this.#epoch.keys.set(file, key)
		}
		const slot = `${kind}\0${file}`
		const cached = this.#facts.get(slot)
		if (cached?.key === key) return cached.value
		const value = compute()
		this.#facts.set(slot, { key, value })
		return value
	}

	// ---- scopes ------------------------------------------------------------------------------------------------
	/** Symbols visible at file level, including imported ones. Values are declarations or `{ module }`. */
	fileScope(file, visiting = new Set()) {
		const cached = this.#epoch.scopes.get(file)
		if (cached) return cached
		const scope = new Map()
		const add = (name, symbol) => {
			const list = scope.get(name)
			if (!list) scope.set(name, [symbol])
			else if (!list.includes(symbol)) list.push(symbol)
		}
		const unit = this.unit(file)
		if (!unit || visiting.has(file)) return scope
		visiting.add(file)
		for (const decl of unit.decls) add(decl.name, decl)
		let complete = true
		for (const directive of unit.imports) {
			const target = this.target(file, directive)
			if (!target || !this.unit(target)) continue
			if (visiting.has(target)) complete = false
			if (directive.module) add(directive.module, { module: target })
			else if (directive.named) {
				const symbols = this.fileScope(target, visiting)
				for (const symbol of directive.symbols) {
					for (const found of symbols.get(symbol.name) ?? []) add(symbol.alias ?? symbol.name, found)
				}
			} else {
				for (const [name, symbols] of this.fileScope(target, visiting)) for (const symbol of symbols) add(name, symbol)
			}
		}
		visiting.delete(file)
		// A scope computed inside an import cycle misses the symbols of the files still being visited.
		if (complete || !visiting.size) this.#epoch.scopes.set(file, scope)
		return scope
	}

	/** C3 linearization, most derived first. Falls back to depth-first order for invalid hierarchies. */
	linearize(contract, visiting = new Set()) {
		const cached = this.#epoch.linear.get(contract)
		if (cached) return cached
		if (visiting.has(contract)) return [contract]
		visiting.add(contract)
		const bases = contract.bases
			.map((base) => this.#path(base.path, { file: contract.file })?.type?.decl)
			.filter((decl) => decl?.kind === 'contract' && decl !== contract)
			.reverse()
		const chains = [...bases.map((base) => [...this.linearize(base, visiting)]), [...bases]]
		const result = [contract]
		for (;;) {
			const open = chains.filter((chain) => chain.length)
			if (!open.length) break
			const pick = open.find((chain) => !open.some((other) => other.indexOf(chain[0]) > 0)) ?? open[0]
			const head = pick[0]
			if (!result.includes(head)) result.push(head)
			for (const chain of chains) {
				const index = chain.indexOf(head)
				if (index >= 0) chain.splice(index, 1)
			}
		}
		visiting.delete(contract)
		this.#epoch.linear.set(contract, result)
		return result
	}

	signature(decl) {
		return decl.role === 'state'
			? this.getter(decl).inputs.map(({ type }) => type)
			: decl.params.map((param) => this.type(param.type, decl))
	}

	#sameSignature(a, b) {
		const left = this.signature(a)
		const right = this.signature(b)
		return left.length === right.length && left.every((type, i) => same(type, right[i]))
	}

	/** Members called `name` as seen from the first contract of `chain`, without the overridden ones. */
	members(chain, name, { inherited = false } = {}) {
		const found = []
		chain.forEach((contract, depth) => {
			for (const member of contract.members) {
				if (member.name !== name || !name) continue
				if (depth || inherited) {
					if (member.vis === 'private') continue
				}
				const hidden = found.some(
					(other) =>
						(member.kind !== 'function' && other.kind === member.kind && member.kind !== 'event') ||
						((other.kind === 'function' || other.role === 'state') &&
							member.kind === 'function' &&
							this.#sameSignature(other, member)),
				)
				if (!hidden) found.push(member)
			}
		})
		return found
	}

	#contractOf(decl) {
		let current = decl
		while (current && current.kind !== 'contract') current = current.parent
		return current
	}

	/** Resolves a dotted name to a meta type, a declaration or a module and reports a reference for every segment. */
	#path(parts, scope, report) {
		if (!parts?.length) return undefined
		const [head, ...rest] = parts
		const chain = scope.contract ? this.linearize(scope.contract) : []
		let symbols = chain.length ? this.members(chain, head.name) : []
		if (!symbols.length) symbols = this.fileScope(scope.file).get(head.name) ?? []
		let current = symbols[0]
		if (!current) {
			report?.(head, undefined)
			return undefined
		}
		if (!current.module) report?.(head, current)
		for (const part of rest) {
			if (current.module) current = this.fileScope(current.module).get(part.name)?.[0]
			else if (current.kind === 'contract') current = this.members(this.linearize(current), part.name)[0]
			else current = undefined
			if (!current) {
				report?.(part, undefined)
				return undefined
			}
			if (!current.module) report?.(part, current)
		}
		if (current.module) return { module: current.module }
		return { decl: current, type: user(current) }
	}

	/** Resolves a type node in the scope of `owner` (a declaration, or `{ file, contract }`). */
	type(node, owner) {
		if (!node) return undefined
		const cached = this.#epoch.types.get(node)
		if (cached) return cached
		const contract = owner.kind ? this.#contractOf(owner) : owner.contract
		const result = this.#type(node, { file: owner.file, contract })
		if (result) this.#epoch.types.set(node, result)
		return result
	}

	#type(node, scope, report) {
		switch (node?.t) {
			case 'elem':
				return isElementary(canonicalElement(node.name)) ? elem(canonicalElement(node.name), node.payable) : undefined
			case 'path':
				return this.#path(node.parts, scope, report)?.type
			case 'map':
				return {
					k: 'map',
					key: this.#type(node.key, scope, report),
					value: this.#type(node.value, scope, report),
					keyName: node.keyName,
					valueName: node.valueName,
				}
			case 'array':
				return {
					k: 'array',
					base: this.#type(node.base, scope, report),
					length: node.length ? this.constant(node.length, scope) : undefined,
				}
			case 'fn':
				return {
					k: 'fn',
					vis: node.vis,
					mut: node.mut,
					params: node.params.map((param) => this.#type(param.type, scope, report)),
					returns: node.returns.map((param) => this.#type(param.type, scope, report)),
				}
			default:
				return undefined
		}
	}

	/** Evaluates a constant array length. Returns NaN when it is not a supported constant expression. */
	constant(node, scope) {
		switch (node?.t) {
			case 'lit':
				return node.kind === 'num' ? Number(node.value.replaceAll('_', '')) : Number.NaN
			case 'tup':
				return this.constant(node.items[0], scope)
			case 'id': {
				const chain = scope.contract ? this.linearize(scope.contract) : []
				const decl = this.members(chain, node.name)[0] ?? this.fileScope(scope.file).get(node.name)?.[0]
				return decl?.init ? this.constant(decl.init, { file: decl.file, contract: this.#contractOf(decl) }) : Number.NaN
			}
			case 'bin': {
				const l = this.constant(node.l, scope)
				const r = this.constant(node.r, scope)
				const operations = { '+': l + r, '-': l - r, '*': l * r, '/': Math.trunc(l / r), '**': l ** r, '%': l % r }
				return operations[node.operator] ?? Number.NaN
			}
			default:
				return Number.NaN
		}
	}

	// ---- binding -----------------------------------------------------------------------------------------------
	/** References of one file, in source order, and the names that could not be resolved. */
	bind(file) {
		return this.#fact('bind', file, () => this.#bind(file))
	}

	#bind(file) {
		const unit = this.unit(file)
		const refs = []
		const unresolved = []
		if (!unit) return { refs, unresolved }
		let uses = []
		const seen = new Set()
		const report = (token, decl) => {
			if (seen.has(token.s)) return
			seen.add(token.s)
			if (decl) refs.push({ s: token.s, e: token.e, name: token.name, decl })
			else unresolved.push({ s: token.s, e: token.e, name: token.name })
		}
		for (const directive of unit.imports) {
			const target = this.target(file, directive)
			if (!target || !this.unit(target)) continue
			const symbols = this.fileScope(target)
			for (const symbol of directive.symbols)
				report(
					symbol,
					symbols.get(symbol.name)?.find((found) => !found.module),
				)
		}

		const bindUsing = (using, scope) => {
			if (using.library) this.#path(using.library, scope, report)
			for (const parts of using.paths) this.#path(parts, scope, report)
			if (using.type) this.#type(using.type, scope, report)
		}
		const bindDoc = (decl, scope) => {
			if (!decl.doc) return
			const text = this.#files.get(file).text.slice(decl.doc.s, decl.doc.e)
			for (const match of text.matchAll(/@(param|return|inheritdoc)[ \t]+([A-Za-z_$][\w$]*)/g)) {
				const s = decl.doc.s + match.index + match[0].length - match[2].length
				const token = { name: match[2], s, e: s + match[2].length }
				if (match[1] === 'inheritdoc') this.#path([token], scope, report)
				else {
					const variables = match[1] === 'param' ? (decl.params ?? decl.fields) : decl.returns
					const found = variables?.find((variable) => variable.name === token.name)
					if (found) report(token, found)
				}
			}
		}
		const bindDeclaration = (decl, contract) => {
			const scope = { file, contract }
			bindDoc(decl, scope)
			uses = []
			decl.uses = uses
			switch (decl.kind) {
				case 'contract': {
					for (const base of decl.bases) {
						this.#path(base.path, { file }, report)
						for (const arg of base.args) infer(arg, { ...scope, contract: decl, locals: [] })
					}
					const own = uses
					for (const using of decl.usings) bindUsing(using, { file, contract: decl })
					for (const member of decl.members) bindDeclaration(member, decl)
					decl.uses = own
					break
				}
				case 'struct':
					for (const field of decl.fields) this.#type(field.type, scope, report)
					break
				case 'udvt':
					this.#type(decl.type, scope, report)
					break
				case 'variable':
					this.#bindType(decl.type, scope, report, infer)
					for (const parts of decl.overrides ?? []) this.#path(parts, scope, report)
					if (decl.init) infer(decl.init, { ...scope, locals: [] })
					break
				case 'event':
				case 'error':
					for (const param of decl.params) this.#type(param.type, scope, report)
					break
				case 'function':
				case 'modifier': {
					const locals = [new Map()]
					for (const variable of [...decl.params, ...decl.returns]) {
						this.#bindType(variable.type, scope, report, infer)
						if (variable.name) locals[0].set(variable.name, variable)
					}
					const inner = { ...scope, locals }
					for (const parts of decl.overrides) this.#path(parts, scope, report)
					for (const mod of decl.mods) {
						const found = this.#path(mod.path, scope, report)?.decl
						if (found?.kind === 'modifier') uses.push({ decl: found, mode: mod.path.length > 1 ? 'static' : 'virtual' })
						for (const arg of mod.args) infer(arg, inner)
					}
					if (decl.body) walk(decl.body, inner)
				}
			}
		}
		const declare = (variable, scope) => {
			this.#bindType(variable.type, scope, report, infer)
			if (variable.name) scope.locals.at(-1).set(variable.name, variable)
			locals.push(variable)
		}
		const walk = (node, scope) => {
			switch (node?.t) {
				case 'scope': {
					const inner = { ...scope, locals: [...scope.locals, new Map()] }
					for (const param of node.params ?? []) declare(param, inner)
					for (const kid of node.kids) walk(kid, inner)
					break
				}
				case 'var':
					if (node.init) infer(node.init, scope)
					for (const variable of node.vars) if (variable) declare(variable, scope)
					break
				case 'expr':
					if (node.x) infer(node.x, scope)
					break
				case 'asm':
					assembly(node.tokens, scope)
			}
		}
		const assembly = (tokens, scope) => {
			const own = new Set()
			for (let i = 0; i < tokens.length; i++) {
				if (tokens[i].v === 'let') {
					for (let j = i + 1; tokens[j]?.k === 'i'; j += 2) {
						own.add(tokens[j].v)
						if (tokens[j + 1]?.v !== ',') break
					}
				} else if (tokens[i].v === 'function') {
					for (let j = i + 1; tokens[j] && tokens[j].v !== '{'; j++) if (tokens[j].k === 'i') own.add(tokens[j].v)
				}
			}
			tokens.forEach((token, i) => {
				if (token.k !== 'i' || own.has(token.v) || tokens[i - 1]?.v === '.') return
				if (tokens[i + 1]?.v === '(') return
				const found = lookup(token.v, scope).filter((symbol) => symbol.kind === 'variable')
				if (found.length) report({ name: token.v, s: token.s, e: token.e }, found[0])
				else if (tokens[i + 1]?.v === '.' && YUL_SUFFIXES.has(tokens[i + 2]?.v)) {
					report({ name: token.v, s: token.s, e: token.e }, undefined)
				}
			})
		}
		const lookup = (name, scope) => {
			for (let i = scope.locals.length - 1; i >= 0; i--) {
				const found = scope.locals[i].get(name)
				if (found) return [found]
			}
			if (scope.contract) {
				const found = this.members(this.linearize(scope.contract), name)
				if (found.length) return found
			}
			return this.fileScope(file).get(name) ?? []
		}
		const infer = (node, scope, call) => this.#infer(node, scope, call, { report, lookup, uses: () => uses, infer })
		const locals = []
		for (const using of unit.usings) bindUsing(using, { file })
		for (const decl of unit.decls) bindDeclaration(decl, undefined)
		refs.sort((a, b) => a.s - b.s)
		return { refs, unresolved, locals }
	}

	/** Like `#type`, and also binds the expressions used as array lengths. */
	#bindType(node, scope, report, infer) {
		this.#type(node, scope, report)
		for (let current = node; current; current = current.base ?? current.value) {
			if (current.t === 'array' && current.length) infer(current.length, { ...scope, locals: scope.locals ?? [] })
		}
	}

	/** Type of a declaration when its name is used as an expression. */
	#valueType(decl) {
		switch (decl.kind) {
			case 'variable':
				return this.type(decl.type, decl.role === 'local' ? { file: decl.file, contract: decl.scope } : decl)
			case 'function':
				return {
					k: 'fn',
					decl,
					params: decl.params.map((param) => this.type(param.type, decl)),
					returns: decl.returns.map((param) => this.type(param.type, decl)),
				}
			case 'event':
			case 'error':
				return { k: 'fn', decl, params: decl.params.map((param) => this.type(param.type, decl)), returns: [] }
			case 'enumValue':
				return user(decl.parent)
			case 'modifier':
				return undefined
			default:
				return meta(user(decl))
		}
	}

	/** 0 exact, 1 implicit conversion, 2 unknown, undefined when the argument cannot be passed. */
	#cost(from, to) {
		if (!from || !to) return 2
		if (same(from, to)) return 0
		if (to.k === 'user' && to.decl.kind === 'udvt') return undefined
		if (from.k === 'lit') {
			if (to.k !== 'elem') return undefined
			if (from.kind === 'num') {
				if (/^u?int/.test(to.name)) return to.name === 'uint256' ? 0 : 1
				if (/^bytes\d/.test(to.name) || to.name === 'address') return 1
				return undefined
			}
			return to.name === 'string' ? 0 : /^bytes/.test(to.name) ? 1 : undefined
		}
		if (from.k === 'elem' && to.k === 'elem') {
			const a = /^(u?int|bytes)(\d+)$/.exec(from.name)
			const b = /^(u?int|bytes)(\d+)$/.exec(to.name)
			if (!a || !b) return undefined
			if (a[1] === b[1]) return Number(a[2]) <= Number(b[2]) ? 1 : undefined
			return a[1] === 'uint' && b[1] === 'int' && Number(a[2]) < Number(b[2]) ? 1 : undefined
		}
		if (from.k === 'user' && to.k === 'user') {
			return from.decl.kind === 'contract' && to.decl.kind === 'contract' && this.linearize(from.decl).includes(to.decl)
				? 1
				: undefined
		}
		if (from.k === 'array' && to.k === 'array')
			return same(from.base, to.base) && to.length === undefined ? 1 : undefined
		if (from.k === 'fn' && to.k === 'fn') return 1
		if (from.k === 'tuple' || from.k === 'inline') return to.k === 'array' ? 1 : undefined
		return undefined
	}

	/** Overload resolution. `receiver` is set for functions attached with `using ... for`. */
	#pick(candidates, call) {
		if (candidates.length < 2 && !candidates[0]?.receiver) return candidates[0]
		if (!call) return candidates[0]
		let best
		let bestCost = Number.POSITIVE_INFINITY
		for (const candidate of candidates) {
			const params = candidate.decl.params
			if (!params) {
				best ??= candidate
				continue
			}
			const args = candidate.receiver ? [candidate.receiver, ...call.types] : call.types
			if (params.length !== args.length) continue
			let types = params.map((param) => this.type(param.type, candidate.decl))
			if (call.names) {
				const byName = call.names.map(({ name }) => params.findIndex((param) => param.name === name))
				if (byName.includes(-1)) continue
				types = [...(candidate.receiver ? [types[0]] : []), ...byName.map((i) => types[i])]
			}
			const costs = args.map((arg, i) => this.#cost(arg, types[i]))
			if (costs.includes(undefined)) continue
			const total = costs.reduce((sum, cost) => sum + cost, 0)
			if (total < bestCost) {
				best = candidate
				bestCost = total
			}
		}
		return best
	}

	#attached(type, name, scope) {
		if (!type) return []
		const found = []
		const contracts = scope.contract ? [scope.contract] : []
		const sources = [
			...contracts.map((contract) => [contract.usings, { file: contract.file, contract }]),
			[this.unit(scope.file)?.usings ?? [], { file: scope.file }],
		]
		const home = type.k === 'user' ? type.decl.file : undefined
		if (home && home !== scope.file) {
			sources.push([(this.unit(home)?.usings ?? []).filter((using) => using.global), { file: home }])
		}
		for (const [usings, owner] of sources) {
			for (const using of usings) {
				if (using.type) {
					const target = this.#type(using.type, owner)
					if (type.k !== 'lit' && target && !same(target, type) && this.#cost(type, target) === undefined) continue
				}
				const add = (decl) => {
					if (decl?.kind !== 'function' || !decl.params.length) return
					if (this.#cost(type, this.type(decl.params[0].type, decl)) === undefined) return
					if (!found.some((other) => other.decl === decl)) found.push({ decl, receiver: type })
				}
				if (using.library) {
					const library = this.#path(using.library, owner)?.decl
					for (const member of library?.members ?? []) if (member.name === name) add(member)
				}
				for (const parts of using.paths) {
					if (parts.at(-1)?.name === name) {
						const head = parts.length === 1 ? this.fileScope(owner.file).get(name) : [this.#path(parts, owner)?.decl]
						for (const decl of head ?? []) add(decl)
					}
				}
			}
		}
		return found
	}

	#infer(node, scope, call, tools) {
		const { report, lookup, infer } = tools
		const choose = (token, candidates, mode) => {
			const list = candidates.filter((symbol) => symbol.decl)
			const picked = this.#pick(list, call) ?? (list.length === 1 && !list[0].receiver ? list[0] : undefined)
			report(token, picked?.decl)
			if (!picked) return undefined
			const { decl } = picked
			if (decl.kind === 'function' || decl.kind === 'modifier') tools.uses().push({ decl, mode })
			else if (call && (decl.kind === 'error' || decl.kind === 'event')) tools.uses().push({ decl, mode: 'static' })
			if (call?.names) {
				const targets = decl.params ?? decl.fields ?? []
				for (const name of call.names) {
					report(
						name,
						targets.find((target) => target.name === name.name),
					)
				}
			}
			if (decl.kind === 'variable' && decl.role === 'local') decl.scope ??= scope.contract
			return this.#valueType(decl)
		}
		const asCandidates = (symbols) => symbols.map((decl) => ({ decl }))
		switch (node?.t) {
			case 'lit':
				return node.kind === 'num' ? NUMBER : node.kind === 'str' ? STRING : BOOL
			case 'type':
				return meta(this.#type(node.type, scope, report))
			case 'new': {
				this.#bindType(node.type, scope, report, infer)
				const type = this.#type(node.type, scope)
				if (call?.names && type?.decl?.kind === 'contract') {
					const params = type.decl.members.find((member) => member.role === 'constructor')?.params ?? []
					for (const name of call.names) {
						report(
							name,
							params.find((param) => param.name === name.name),
						)
					}
				}
				return { k: 'fn', returns: [type] }
			}
			case 'id': {
				const { name } = node
				if (name === 'this') return scope.contract ? user(scope.contract) : undefined
				if (name === 'super') return scope.contract ? { k: 'super', contract: scope.contract } : undefined
				const symbols = lookup(name, scope)
				if (symbols[0]?.module) return { k: 'module', file: symbols[0].module }
				if (symbols.length) return choose(node, asCandidates(symbols), 'virtual')
				if (name === '_') return undefined
				if (name === 'payable') return meta(elem('address', true))
				if (name === 'type') return magic('type')
				if (Object.hasOwn(BUILTIN_MEMBERS, name)) return magic(name)
				if (Object.hasOwn(BUILTIN_FUNCTIONS, name)) return fnType(BUILTIN_FUNCTIONS[name])
				report(node, undefined)
				return undefined
			}
			case 'mem':
				return this.#member(node, infer(node.obj, scope), scope, call, choose, tools)
			case 'idx': {
				const object = infer(node.obj, scope)
				if (node.index) infer(node.index, scope)
				if (node.upper) infer(node.upper, scope)
				if (node.slice) return object
				if (object?.k === 'map') return object.value
				if (object?.k === 'array') return object.base
				if (object?.k === 'meta') return meta({ k: 'array', base: object.type })
				return object?.k === 'elem' ? elem('bytes1') : undefined
			}
			case 'opts':
				for (const arg of node.args) infer(arg, scope)
				return infer(node.fn, scope, call)
			case 'call':
				return this.#call(node, scope, tools)
			case 'tup': {
				const types = node.items.map((item) =>
					item ? infer(item, scope, node.items.length === 1 ? call : undefined) : undefined,
				)
				return tupleOf(types)
			}
			case 'arr': {
				const types = node.items.map((item) => infer(item, scope))
				return { k: 'array', base: types[0]?.k === 'lit' ? undefined : types[0], length: types.length }
			}
			case 'un': {
				const operand = infer(node.x, scope)
				return node.operator === '!' ? BOOL : operand
			}
			case 'bin': {
				const left = infer(node.l, scope)
				const right = infer(node.r, scope)
				if (node.compares) return BOOL
				if (left?.k === 'lit') return node.operator === '<<' || node.operator === '**' ? UINT : right
				if (right?.k === 'elem' && left?.k === 'elem' && !['<<', '>>', '**'].includes(node.operator)) {
					return this.#cost(left, right) === undefined ? left : right
				}
				return left
			}
			case 'cond': {
				infer(node.c, scope)
				const a = infer(node.a, scope)
				const b = infer(node.b, scope)
				if (a?.k !== 'lit') return a
				return b?.k !== 'lit' ? b : a.kind === 'num' ? UINT : elem('string')
			}
			case 'asg': {
				const left = infer(node.l, scope)
				infer(node.r, scope)
				return left
			}
			default:
				return undefined
		}
	}

	/** Whether a call with these arguments can bind to `decl` itself. */
	#accepts(decl, call) {
		if (!decl.params) return this.getter(decl).inputs.length === call.types.length
		return (
			decl.params.length === call.types.length &&
			call.types.every((type, i) => this.#cost(type, this.type(decl.params[i].type, decl)) !== undefined)
		)
	}

	#member(node, object, scope, call, choose, tools) {
		const { name } = node
		if (!object) {
			tools.report(node, undefined)
			return undefined
		}
		const candidates = (symbols, mode) =>
			choose(
				node,
				symbols.map((decl) => ({ decl })),
				mode,
			)
		if (object[MAGIC]) return BUILTIN_MEMBERS[object.member]?.[name]
		if (object.k === 'module') {
			const symbols = this.fileScope(object.file).get(name) ?? []
			return symbols[0]?.module ? { k: 'module', file: symbols[0].module } : candidates(symbols, 'static')
		}
		if (object.k === 'super')
			return candidates(this.members(this.linearize(object.contract).slice(1), name, { inherited: true }), 'super')
		if (object.k === 'typeInfo') {
			if (name === 'interfaceId') return elem('bytes4')
			return name === 'max' || name === 'min' ? object.type : name === 'name' ? elem('string') : BYTES
		}
		if (object.k === 'meta') {
			const { type } = object
			if (type?.k === 'elem') return fnType([type])
			const decl = type?.decl
			if (decl?.kind === 'enum')
				return candidates(
					decl.values.filter((value) => value.name === name),
					'static',
				)
			if (decl?.kind === 'udvt') {
				const underlying = this.type(decl.type, decl)
				return fnType([name === 'wrap' ? type : underlying])
			}
			if (decl?.kind === 'contract') return candidates(this.members(this.linearize(decl), name), 'static')
			return undefined
		}
		if (object.k === 'user' && object.decl.kind === 'contract') {
			const symbols = this.members(this.linearize(object.decl), name).filter(
				(member) => member.vis === 'external' || member.vis === 'public',
			)
			if (symbols.length) {
				const attached = this.#attached(object, name, scope)
				// Attached library functions overload the contract's own ones and run as internal calls.
				if (attached.length && call) {
					const own = this.#pick(
						symbols.map((decl) => ({ decl })),
						call,
					)
					if (!own || (symbols.length === 1 && !this.#accepts(symbols[0], call)))
						return choose(node, attached, 'static')
				}
				const type = candidates(symbols, 'external')
				const picked = symbols.length === 1 ? symbols[0] : type?.decl
				return picked?.role === 'state'
					? { k: 'fn', decl: picked, returns: this.getter(picked).outputs.map((o) => o.type) }
					: type
			}
		}
		if (object.k === 'user' && object.decl.kind === 'struct') {
			const fields = object.decl.fields.filter((field) => field.name === name)
			if (fields.length) return candidates(fields, 'static')
		}
		if (object.k === 'array' || (object.k === 'elem' && (object.name === 'bytes' || object.name === 'string'))) {
			if (name === 'length') return UINT
			if (name === 'push') return fnType([object.k === 'array' ? object.base : elem('bytes1')])
			if (name === 'pop') return fnType([])
		}
		if (object.k === 'elem' && object.name === 'address' && Object.hasOwn(ADDRESS_MEMBERS, name))
			return ADDRESS_MEMBERS[name]
		if (object.k === 'elem' && name === 'length') return elem('uint8')
		if (object.k === 'fn') {
			if (name === 'selector') return elem(object.decl?.kind === 'event' ? 'bytes32' : 'bytes4')
			if (name === 'address') return ADDRESS
			if (name === 'value' || name === 'gas') return object
		}
		const attached = this.#attached(object, name, scope)
		if (attached.length) return choose(node, attached, 'static')
		tools.report(node, undefined)
		return undefined
	}

	#call(node, scope, tools) {
		const { infer } = tools
		const { fn } = node
		if (fn.t === 'id' && fn.name === 'type' && node.args.length === 1) {
			const target = infer(node.args[0], scope)
			return { k: 'typeInfo', type: target?.type }
		}
		if (fn.t === 'mem' && fn.obj.t === 'id' && fn.obj.name === 'abi' && fn.name === 'decode') {
			infer(node.args[0], scope)
			const target = node.args[1] && infer(node.args[1], scope)
			const items = target?.k === 'tuple' ? target.items : [target]
			return tupleOf(items.map((item) => item?.type))
		}
		const types = node.args.map((arg) => infer(arg, scope))
		const callee = infer(fn, scope, { types, names: node.names })
		if (!callee) return undefined
		if (callee.k === 'meta') return callee.type
		if (callee.k === 'fn') return tupleOf(callee.returns)
		return undefined
	}

	// ---- queries -----------------------------------------------------------------------------------------------
	/** All declarations of a file, including parameters, fields and locals. */
	declarations(file) {
		return this.#fact('declarations', file, () => {
			const result = []
			const visit = (decl) => {
				if (decl.name) result.push(decl)
				for (const key of ['members', 'params', 'returns', 'fields', 'values'])
					for (const child of decl[key] ?? []) visit(child)
			}
			for (const decl of this.unit(file)?.decls ?? []) visit(decl)
			return [...result, ...(this.bind(file).locals ?? []).filter((decl) => decl.name)]
		})
	}

	/** The declaration referenced or declared at `offset`, with the span under the cursor. */
	at(file, offset) {
		const inside = ({ s, e }) => s <= offset && offset <= e
		const ref = this.bind(file).refs.find(inside)
		if (ref) return ref
		const decl = this.declarations(file).find(inside)
		return decl && { s: decl.s, e: decl.e, name: decl.name, decl }
	}

	/** Name span of `decl` in the current text. */
	span(decl) {
		return decl
	}

	contract(file, name) {
		return this.unit(file)?.decls.find((decl) => decl.kind === 'contract' && decl.name === name)
	}

	/** Every ABI-visible member called `name` of `contract`, overridden ones included. */
	exposed(contract, name) {
		return this.linearize(contract).flatMap((base) =>
			base.members.filter((member) => member.name === name && member.vis !== 'private' && member.vis !== 'internal'),
		)
	}

	/** `decl` plus every declaration the compiler forces to share its name through overriding. */
	family(decl) {
		if (decl.kind !== 'function' && decl.kind !== 'modifier' && decl.role !== 'state') return new Set([decl])
		if (decl.role === 'constructor') return new Set([decl])
		this.#epoch.families ??= new Map()
		let groups = this.#epoch.families.get(decl.name)
		if (!groups) {
			groups = new Map()
			for (const file of this.files()) {
				const unit = this.unit(file)
				for (const contract of unit.decls) {
					if (contract.kind !== 'contract') continue
					const seen = []
					for (const base of this.linearize(contract)) {
						for (const member of base.members) {
							if (member.name !== decl.name || member.vis === 'private') continue
							const isVariable = member.role === 'state'
							if (isVariable ? member.vis !== 'public' : member.kind !== 'function' && member.kind !== 'modifier')
								continue
							const twin = seen.find(
								(other) =>
									other.kind === 'modifier' || member.kind === 'modifier' || this.#sameSignature(other, member),
							)
							if (!twin) {
								seen.push(member)
								continue
							}
							const merged = new Set([...(groups.get(twin) ?? [twin]), ...(groups.get(member) ?? [member])])
							for (const item of merged) groups.set(item, merged)
						}
					}
				}
			}
			this.#epoch.families.set(decl.name, groups)
		}
		return groups.get(decl) ?? new Set([decl])
	}

	/** Every reference to any declaration of `targets` in the known files, plus same-named unresolved mentions. */
	references(targets) {
		const refs = []
		const uncertain = []
		const names = new Set([...targets].map((decl) => decl.name))
		for (const file of this.files()) {
			const unit = this.unit(file)
			// A file can only mention a declaration by its name, or by an alias that itself needs the name.
			if (![...names].some((name) => unit.names.has(name)) && !this.#aliases(file, targets)) continue
			const bound = this.bind(file)
			for (const ref of bound.refs) if (targets.has(ref.decl)) refs.push({ file, ...ref })
			for (const ref of bound.unresolved) if (names.has(ref.name)) uncertain.push({ file, ...ref })
		}
		return { refs, uncertain }
	}

	#aliases(file, targets) {
		for (const [name, symbols] of this.fileScope(file)) {
			for (const symbol of symbols) if (targets.has(symbol) && symbol.name !== name) return true
		}
		return false
	}

	// ---- ABI ---------------------------------------------------------------------------------------------------
	getter(decl) {
		const inputs = []
		let name = ''
		let type = this.type(decl.type, decl)
		while (type?.k === 'map' || type?.k === 'array') {
			inputs.push({ name: type.k === 'map' ? type.keyName : '', type: type.k === 'map' ? type.key : UINT })
			name = type.k === 'map' ? (type.valueName ?? '') : ''
			type = type.k === 'map' ? type.value : type.base
		}
		const outputs =
			type?.decl?.kind === 'struct'
				? type.decl.fields
						.map((field) => ({ name: field.name, type: this.type(field.type, field) }))
						.filter((field) => field.type?.k !== 'map' && field.type?.k !== 'array')
				: [{ name, type }]
		return { inputs, outputs }
	}

	#abiType(type) {
		switch (type?.k) {
			case 'elem':
				return { type: type.name, internalType: type.payable ? 'address payable' : type.name }
			case 'array': {
				const base = this.#abiType(type.base)
				const suffix = `[${type.length ?? ''}]`
				return { ...base, type: base.type + suffix, internalType: base.internalType + suffix }
			}
			case 'user': {
				const { decl } = type
				const qualified = decl.parent ? `${decl.parent.name}.${decl.name}` : decl.name
				if (decl.kind === 'contract') return { type: 'address', internalType: `contract ${decl.name}` }
				if (decl.kind === 'enum') return { type: 'uint8', internalType: `enum ${qualified}` }
				if (decl.kind === 'udvt')
					return { type: this.#abiType(this.type(decl.type, decl)).type, internalType: qualified }
				if (decl.kind === 'struct') {
					return {
						type: 'tuple',
						internalType: `struct ${qualified}`,
						components: decl.fields.map((field) => this.#abiParameter(field.name, this.type(field.type, field))),
					}
				}
				throw new Error(`'${decl.name}' is not a type`)
			}
			case 'fn':
				if (type.vis === 'external') return { type: 'function', internalType: this.#functionTypeName(type) }
				throw new Error('internal function type in ABI')
			default:
				throw new Error('unresolved type in ABI')
		}
	}

	#functionTypeName({ params, returns, mut }) {
		const names = (types) => `(${types.map((type) => this.#abiType(type).internalType).join(',')})`
		return `function ${names(params)}${mut && ` ${mut}`} external${returns.length ? ` returns ${names(returns)}` : ''}`
	}

	#abiParameter(name, type) {
		return { name, ...this.#abiType(type) }
	}

	/**
	 * ABI of every contract declared in `file`, or a reason per contract for which it cannot be derived.
	 * @returns {Map<string, { abi?: object[], error?: string }>}
	 */
	abis(file) {
		return this.#fact('abi', file, () => {
			const result = new Map()
			for (const contract of this.unit(file)?.decls ?? []) {
				if (contract.kind !== 'contract' || !contract.name) continue
				try {
					result.set(contract.name, { abi: this.#abi(contract) })
				} catch (error) {
					result.set(contract.name, { error: error.message })
				}
			}
			return result
		})
	}

	#abi(contract) {
		const chain = this.linearize(contract)
		const missing = contract.bases.find((base) => !this.#path(base.path, { file: contract.file }))
		if (missing) throw new Error(`unresolved base '${missing.path.map(({ name }) => name).join('.')}'`)
		const parameters = (owner, params, indexed) =>
			params.map((param) => ({
				...this.#abiParameter(param.name, this.type(param.type, owner)),
				...(indexed ? { indexed: param.indexed } : {}),
			}))
		const abi = []
		const exposed = []
		for (const [depth, base] of chain.entries()) {
			for (const member of base.members) {
				if (member.role === 'constructor') {
					if (!depth && !contract.isAbstract) {
						const stateMutability = member.mut === 'payable' ? 'payable' : 'nonpayable'
						abi.push({ type: 'constructor', inputs: parameters(member, member.params), stateMutability })
					}
				} else if (member.role === 'receive' || member.role === 'fallback') {
					if (!exposed.some((other) => other.role === member.role)) {
						exposed.push(member)
						abi.push({ type: member.role, stateMutability: member.mut })
					}
				} else if (
					(member.kind === 'function' || member.role === 'state') &&
					['public', 'external'].includes(member.vis)
				) {
					if (exposed.some((other) => other.name === member.name && this.#sameSignature(other, member))) continue
					exposed.push(member)
					if (member.kind === 'function') {
						abi.push({
							type: 'function',
							name: member.name,
							inputs: parameters(member, member.params),
							outputs: parameters(member, member.returns),
							stateMutability: member.mut,
						})
					} else {
						const { inputs, outputs } = this.getter(member)
						abi.push({
							type: 'function',
							name: member.name,
							inputs: inputs.map(({ name, type }) => this.#abiParameter(name, type)),
							outputs: outputs.map(({ name, type }) => this.#abiParameter(name, type)),
							stateMutability: 'view',
						})
					}
				}
			}
		}
		const reported = new Set(
			chain.flatMap((base) => base.members.filter(({ kind }) => kind === 'event' || kind === 'error')),
		)
		if (contract.role !== 'interface') for (const decl of this.#reachable(chain, exposed)) reported.add(decl)
		const seen = new Set()
		for (const decl of reported) {
			const inputs = parameters(decl, decl.params, decl.kind === 'event')
			const key = `${decl.kind}${decl.name}${JSON.stringify(inputs)}`
			if (seen.has(key)) continue
			seen.add(key)
			abi.push({
				type: decl.kind,
				name: decl.name,
				inputs,
				...(decl.kind === 'event' ? { anonymous: decl.anonymous } : {}),
			})
		}
		return abi
	}

	/** Errors and events used by code reachable from the external interface, which solc also lists in the ABI. */
	#reachable(chain, exposed) {
		const found = new Set()
		const seen = new Set()
		const enter = (decl) => {
			if (seen.has(decl)) return
			seen.add(decl)
			this.bind(decl.file)
			const home = this.#contractOf(decl)
			for (const use of decl.uses ?? []) {
				const target = use.decl
				if (target.kind === 'event' || target.kind === 'error') {
					found.add(target)
					continue
				}
				if (use.mode === 'external') continue
				const owner = this.#contractOf(target)
				// `Other.fn` inside abi.encodeCall names a function of a contract that is not part of this one.
				if (owner && owner.role !== 'library' && !chain.includes(owner)) continue
				if (owner?.role === 'library' && (target.vis === 'public' || target.vis === 'external')) continue
				if (use.mode === 'virtual' && chain.includes(owner) && target.vis !== 'private') {
					enter(this.#override(chain, target) ?? target)
				} else if (use.mode === 'super') {
					enter(this.#override(chain.slice(chain.indexOf(home) + 1), target) ?? target)
				} else enter(target)
			}
		}
		for (const base of chain) {
			enter(base)
			for (const member of base.members) if (member.role === 'constructor' || member.role === 'state') enter(member)
		}
		for (const decl of exposed) enter(decl)
		return found
	}

	#override(chain, target) {
		for (const base of chain) {
			for (const member of base.members) {
				if (member === target) return member
				if (member.kind !== target.kind || member.name !== target.name || (target.kind === 'function' && !member.body))
					continue
				if (target.kind === 'modifier' || this.#sameSignature(member, target)) return member
			}
		}
		return undefined
	}
}

/** Reserved words that can never be a new name. */
export const isRenameTarget = (name) => {
	if (!isIdentifier(name)) return false
	const unit = parse(`contract C { function ${name}() public { uint ${name}; ${name} = 1; } }`, 'probe.sol')
	return !unit.errors.length && lex(name).tokens.length === 2 && !RESERVED.has(name)
}
const RESERVED = new Set(
	'after alias apply auto byte case copyof default define final implements in inline let macro match mutable null of partial promise reference relocatable sealed sizeof static supports switch typedef typeof var true false this super memory storage calldata public private internal external pure view payable constant immutable virtual override anonymous indexed is abstract using wei gwei ether seconds minutes hours days weeks'.split(
		' ',
	),
)
