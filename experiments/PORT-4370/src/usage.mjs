/**
 * Finds the errors and events a contract can raise.
 *
 * solc lists them in the ABI even when they come from a library or a free function, so the
 * interface depends on which bodies are reachable. This module walks bodies with a light
 * type inference. Where it cannot tell which overload or attached function a call means, it
 * records every option as uncertain. `usageOf` then computes a lower bound from certain
 * references and an upper bound from all of them. Equal bounds prove the answer, unequal
 * bounds make the caller fall back to solc.
 */
import { stringValue, Unsupported } from './lexer.mjs'
import { parseArguments, parseBody } from './parser.mjs'
import { elementary, integerRange, memo } from './program.mjs'

/** @typedef {import('./parser.mjs').Node} Node */
/** @typedef {import('./program.mjs').Type} Type */
/** @typedef {import('./program.mjs').Program} Program */
/** @typedef {{ v: string, [key: string]: any }} Value */
/** @typedef {{ vars: Map<string, Type>, parent?: Env }} Env */
/**
 * @typedef {object} Ref
 * @property {'call' | 'error' | 'event'} what
 * @property {'static' | 'virtual' | 'super'} mode
 * @property {Node[]} options
 * @property {boolean} sure
 * @property {Node} [from] contract whose `super` this is
 */

const UINT = elementary('uint256')
const BOOL = elementary('bool')
const BYTES = elementary('bytes')
const STRING = elementary('string')
const ADDRESS = elementary('address')
const BYTES32 = elementary('bytes32')
const BYTES4 = elementary('bytes4')

/** @param {Type | undefined} type @returns {Value} */
const typed = (type) => ({ v: 'value', type })
const UNKNOWN = typed(undefined)
const NOTHING = { v: 'tuple', items: [] }
const LOW_LEVEL = { v: 'tuple', items: [typed(BOOL), typed(BYTES)] }

/** Members of `block`, `msg`, `tx` and `abi`. */
const NAMESPACES = {
	block: {
		timestamp: UINT,
		number: UINT,
		chainid: UINT,
		basefee: UINT,
		blobbasefee: UINT,
		gaslimit: UINT,
		difficulty: UINT,
		prevrandao: UINT,
		coinbase: elementary('address', true),
	},
	msg: { sender: ADDRESS, value: UINT, data: BYTES, sig: BYTES4 },
	tx: { origin: ADDRESS, gasprice: UINT },
}
/** @type {Record<string, Type | undefined>} */
const FUNCTIONS = {
	gasleft: UINT,
	keccak256: BYTES32,
	sha256: BYTES32,
	ripemd160: elementary('bytes20'),
	ecrecover: ADDRESS,
	addmod: UINT,
	mulmod: UINT,
	blockhash: BYTES32,
	blobhash: BYTES32,
	require: undefined,
	assert: undefined,
	revert: undefined,
	selfdestruct: undefined,
}
/** @type {Record<string, Type>} */
const ADDRESS_MEMBERS = { balance: UINT, code: BYTES, codehash: BYTES32 }
const COMPARISONS = new Set(['==', '!=', '<', '>', '<=', '>=', '&&', '||'])

class Walker {
	/** @param {Program} program @param {import('./program.mjs').Scope} scope */
	constructor(program, scope) {
		this.program = program
		this.scope = scope
		/** @type {Ref[]} */
		this.refs = []
	}

	/** @param {Ref['what']} what @param {Node[]} options @param {boolean} sure @param {Ref['mode']} [mode] @param {Node} [from] */
	record(what, options, sure, mode = 'static', from = undefined) {
		if (options.length > 0) this.refs.push({ what, mode, options, sure, from })
	}

	// Statements

	/** @param {Node} node @param {Env} env */
	statement(node, env) {
		switch (node.t) {
			case 'Block': {
				const inner = { vars: new Map(), parent: env }
				for (const child of node.body) this.statement(child, inner)
				return
			}
			case 'Declare': {
				for (const expr of node.exprs) this.expr(expr, env)
				for (const local of node.vars) env.vars.set(local.name, this.program.resolveType(local.type, this.scope))
				return
			}
			case 'If':
			case 'While':
				for (const expr of node.exprs) this.expr(expr, env)
				for (const child of node.body) this.statement(child, { vars: new Map(), parent: env })
				return
			case 'For': {
				const inner = { vars: new Map(), parent: env }
				if (node.init) this.statement(node.init, inner)
				for (const expr of node.exprs) this.expr(expr, inner)
				for (const child of node.body) this.statement(child, { vars: new Map(), parent: inner })
				return
			}
			case 'Emit': {
				if (node.call.t !== 'Call') throw new Unsupported('emit without a call', this.scope.file, node.pos)
				const args = this.args(node.call, env)
				const callee = this.expr(node.call.callee, env, true)
				const events = (callee.decls ?? []).filter((/** @type {Node} */ d) => d.t === 'Event')
				if (events.length === 0) throw new Unsupported('cannot resolve event', this.scope.file, node.pos)
				const { options, sure } = this.select(events, args, node.call.names)
				this.record('event', options, sure)
				return
			}
			case 'Revert':
				this.expr(node.call, env)
				return
			case 'Try': {
				this.expr(node.call, env)
				for (const clause of node.clauses) this.statement(clause.body, this.bind(clause.params, env))
				return
			}
			default:
				for (const expr of node.exprs) this.expr(expr, env)
		}
	}
	/** Scope that holds named parameters. @param {Node[]} params @param {Env} [parent] @returns {Env} */
	bind(params, parent) {
		const vars = new Map()
		for (const p of params) if (p.name) vars.set(p.name, this.program.resolveType(p.type, this.scope))
		return { vars, parent }
	}

	// Expressions

	/** @param {Node} call @param {Env} env @returns {Value[]} */
	args(call, env) {
		return call.args.map((/** @type {Node} */ arg) => this.expr(arg, env))
	}
	/**
	 * Visits an expression, records what it refers to and returns what is known of its value.
	 * @param {Node} node @param {Env} env @param {boolean} [called] whether this is the callee of a call
	 * @returns {Value}
	 */
	expr(node, env, called = false) {
		const value = this.visit(node, env)
		// A function named without being called may be called through a pointer later.
		if (!called && value.v === 'functions') {
			this.reference(value, value.decls, value.decls.length === 1)
			const [decl] = value.decls
			return value.decls.length === 1 ? typed(this.functionType(decl)) : UNKNOWN
		}
		if (!called && value.v === 'bound') {
			this.record('call', value.attached.filter(isInternal), false)
			return UNKNOWN
		}
		return value
	}
	/** @param {Node} decl @returns {Type} */
	functionType(decl) {
		return {
			k: 'fn',
			params: this.program.paramTypes(decl),
			returns: this.program.returnTypes(decl),
			visibility: 'internal',
			mutability: decl.mutability,
		}
	}
	/** @param {Value} value @param {Node[]} options @param {boolean} sure */
	reference(value, options, sure) {
		this.record('call', options.filter(isInternal), sure && options.every(isInternal), value.mode, value.from)
	}
	/** @param {Node} node @param {Env} env @returns {Value} */
	visit(node, env) {
		switch (node.t) {
			case 'Id':
				return this.identifier(node, env)
			case 'Member':
				return this.member(node, env)
			case 'Call':
				return this.call(node, env)
			case 'Options':
				for (const expr of node.exprs) this.expr(expr, env)
				return this.expr(node.object, env, true)
			case 'Index':
				return this.index(node, env)
			case 'Number':
				return { v: 'number', node }
			case 'String':
				return { v: 'string', node }
			case 'Bool':
				return typed(BOOL)
			case 'TypeName':
				return { v: 'type', type: this.program.resolveType(node.type, this.scope) }
			case 'TypeInfo':
				return { v: 'typeinfo', type: this.program.resolveType(node.type, this.scope) }
			case 'New':
				return { v: 'new', type: this.program.resolveType(node.type, this.scope) }
			case 'Tuple': {
				const items = node.items.map((/** @type {Node | undefined} */ item) => (item ? this.expr(item, env) : UNKNOWN))
				return items.length === 1 ? items[0] : { v: 'tuple', items }
			}
			case 'InlineArray': {
				for (const item of node.items) this.expr(item, env)
				return UNKNOWN
			}
			case 'Conditional': {
				this.expr(node.test, env)
				const yes = this.expr(node.yes, env)
				const no = this.expr(node.no, env)
				return yes.v === 'value' && yes.type ? yes : no.v === 'value' ? no : UNKNOWN
			}
			case 'Assign': {
				const left = this.expr(node.left, env)
				const right = this.expr(node.right, env)
				if (node.op !== '=') this.operator(node.op.slice(0, -1), [left, right])
				return left
			}
			case 'Unary': {
				const arg = this.expr(node.arg, env)
				if (node.op === 'delete') return NOTHING
				return this.operator(node.op, [arg]) ?? (node.op === '!' ? typed(BOOL) : arg)
			}
			case 'Binary': {
				const left = this.expr(node.left, env)
				const right = this.expr(node.right, env)
				const overloaded = this.operator(node.op, [left, right])
				if (overloaded) return overloaded
				if (COMPARISONS.has(node.op)) return typed(BOOL)
				if (left.v === 'number' && right.v === 'number') return { v: 'number', node: undefined }
				return arithmeticResult(node.op, left, right)
			}
			default:
				throw new Unsupported(`unexpected ${node.t}`, this.scope.file, node.pos)
		}
	}
	/** @param {Node} node @param {Env} env @returns {Value} */
	identifier(node, env) {
		const { name } = node
		for (let e = /** @type {Env | undefined} */ (env); e; e = e.parent) {
			const type = e.vars.get(name)
			if (type) return typed(type)
		}
		const { contract } = this.scope
		if (contract && name === 'this') return typed(this.program.typeOfDeclaration(contract))
		if (contract && name === 'super') return { v: 'super', from: contract }
		const decls = this.program.lookup(this.scope, name)
		if (decls.length > 0) return this.declared(decls, node)
		if (name in NAMESPACES || name === 'abi') return { v: 'namespace', name }
		if (name in FUNCTIONS) return { v: 'builtin', type: FUNCTIONS[name] }
		throw new Unsupported(`cannot resolve ${name}`, this.scope.file, node.pos)
	}
	/** @param {Node[]} decls @param {Node} node @returns {Value} */
	declared(decls, node) {
		const [first] = decls
		switch (first?.t) {
			case 'Variable':
				return typed(this.program.resolveType(first.type, this.program.scopeOf(first)))
			case 'Function': {
				const functions = this.distinct(decls.filter((d) => d.t === 'Function' && d.visibility !== 'external'))
				if (functions.length === 0) break
				// A library or free function is not virtual, so both modes agree for it.
				return { v: 'functions', decls: functions, mode: 'virtual' }
			}
			case 'Error':
			case 'Event':
				return { v: 'signals', decls }
			case 'Module':
				return { v: 'module', file: first.target }
			case 'Contract':
			case 'Struct':
			case 'Enum':
			case 'ValueType':
				return { v: 'type', type: this.program.typeOfDeclaration(first), decl: first }
		}
		throw new Unsupported(`cannot use ${node.name} here`, this.scope.file, node.pos)
	}
	/** Drops overridden functions, keeping the most derived first. @param {Node[]} decls */
	distinct(decls) {
		const seen = new Set()
		return decls.filter((decl) => {
			const key = this.program.overrideKey(decl)
			if (seen.has(key)) return false
			seen.add(key)
			return true
		})
	}
	/** @param {Node} node @param {Env} env @returns {Value} */
	member(node, env) {
		const { name } = node
		const object = this.expr(node.object, env)
		switch (object.v) {
			case 'namespace':
				if (object.name === 'abi')
					return { v: 'builtin', type: name === 'decode' ? undefined : BYTES, decode: name === 'decode' }
				return typed(/** @type {Record<string, Type>} */ (NAMESPACES[/** @type {'msg'} */ (object.name)])[name])
			case 'module':
				return this.declared(this.require(this.program.lookupFile(object.file, name), node), node)
			case 'super': {
				const { from } = object
				const above = this.program
					.linearize(from)
					.slice(1)
					.flatMap((base) => this.program.members(base).get(name) ?? [])
					.filter((d) => d.t === 'Function' && d.body && d.visibility !== 'private' && d.visibility !== 'external')
				return { v: 'functions', decls: this.distinct(this.require(above, node)), mode: 'super', from }
			}
			case 'type':
				return this.staticMember(object, node)
			case 'typeinfo':
				if (name === 'max' || name === 'min') return typed(object.type)
				return typed(name === 'name' ? STRING : name === 'interfaceId' ? BYTES4 : BYTES)
			case 'signals':
				return typed(object.decls[0].t === 'Event' ? BYTES32 : BYTES4)
			case 'value':
				return this.valueMember(object.type, node)
			default:
				return this.valueMember(undefined, node)
		}
	}
	/** @param {Node[]} decls @param {Node} node */
	require(decls, node) {
		if (decls.length === 0) throw new Unsupported(`cannot resolve member ${node.name}`, this.scope.file, node.pos)
		return decls
	}
	/** `X.name` where X is a type. @param {Value} object @param {Node} node @returns {Value} */
	staticMember(object, node) {
		const { type } = object
		const { name } = node
		if (type.k === 'enum') return typed(type)
		if (type.k === 'udvt') {
			if (name === 'wrap') return { v: 'builtin', type }
			if (name === 'unwrap') return { v: 'builtin', type: type.under }
		}
		if (type.k === 'elem' && name === 'concat') return { v: 'builtin', type }
		if (type.k !== 'contract') throw new Unsupported(`unknown member ${name}`, this.scope.file, node.pos)
		const container = type.decl
		const { contract } = this.scope
		const decls = this.require(this.program.lookupContract(container, name), node)
		if (decls[0]?.t !== 'Function') return this.declared(decls, node)
		const functions = this.distinct(decls.filter((d) => d.t === 'Function'))
		const internal =
			container.kind === 'library' || (contract !== undefined && this.program.derivesFrom(contract, container))
				? functions.filter((d) => isInternal(d) && (d.body || container.kind === 'library'))
				: []
		if (internal.length === functions.length) return { v: 'functions', decls: functions, mode: 'static' }
		if (internal.length === 0) return { v: 'declared', decls: functions }
		return { v: 'mixed', decls: functions, internal }
	}
	/** `x.name` where x is a value of the given type, if known. @param {Type | undefined} type @param {Node} node @returns {Value} */
	valueMember(type, node) {
		const { name } = node
		const attached = this.attached(type, name)
		/** @type {Node[]} */
		let own = []
		if (type?.k === 'struct') {
			const field = this.program.fields(type).find((f) => f.name === name)
			if (field) return typed(field.type)
		} else if (type?.k === 'contract') {
			const decls = this.program.lookupContract(type.decl, name)
			if (decls[0]?.t === 'Variable') {
				if (attached.length === 0) return { v: 'getter', decl: decls[0] }
			} else
				own = this.distinct(
					decls.filter((d) => d.t === 'Function' && d.visibility !== 'internal' && d.visibility !== 'private'),
				)
		} else if (attached.length === 0) return builtinMember(type, name)
		if (own.length === 0 && attached.length === 0) return UNKNOWN
		return {
			v: 'bound',
			own,
			attached: attached.map((a) => a.decl),
			receiver: typed(type),
			certain: attached.every((a) => a.sure),
		}
	}
	/**
	 * Functions that `using` directives attach to a type under a name.
	 * @param {Type | undefined} type @param {string} name
	 */
	attached(type, name) {
		const { program, scope } = this
		/** @type {{ directive: Node, from: import('./program.mjs').Scope, global: boolean }[]} */
		const directives = []
		for (const directive of scope.contract?.using ?? []) directives.push({ directive, from: scope, global: false })
		for (const directive of program.unit(scope.file).using)
			directives.push({ directive, from: { file: scope.file }, global: false })
		const homes = type ? (type.decl && !type.decl.owner ? [type.decl.file] : []) : [...program.units.keys()]
		for (const file of homes) {
			if (file === scope.file) continue
			for (const directive of program.unit(file).using) {
				if (directive.global) directives.push({ directive, from: { file }, global: true })
			}
		}
		/** @type {Map<Node, boolean>} */
		const found = new Map()
		for (const { directive, from } of directives) {
			let sure = type !== undefined
			if (type && directive.target) {
				const target = program.resolveType(directive.target, from)
				if (program.identity(target) !== program.identity(type)) continue
				if (target.k === 'elem' && target.payable !== type.payable) sure = false
			}
			/** @type {Node[]} */
			let functions
			if (directive.library) {
				const library = program.lookupPath(from, directive.library)[0]
				if (library?.t !== 'Contract') throw new Unsupported('cannot resolve using directive', from.file, directive.pos)
				functions = (program.members(library).get(name) ?? []).filter((d) => d.visibility !== 'private')
			} else {
				functions = directive.functions
					.filter((/** @type {any} */ f) => f.operator === undefined && f.path.at(-1) === name)
					.flatMap((/** @type {any} */ f) => program.lookupPath(from, f.path))
			}
			for (const decl of functions) {
				if (decl.t !== 'Function' || decl.params.length === 0) continue
				if (type) {
					const fits = this.fits(typed(type), /** @type {Type} */ (program.paramTypes(decl)[0]))
					if (fits === false) continue
					if (fits === undefined) sure = false
				}
				found.set(decl, sure || found.get(decl) === true)
			}
		}
		return [...found].map(([decl, sure]) => ({ decl, sure }))
	}
	/** Applies user-defined operators. @param {string} op @param {Value[]} operands @returns {Value | undefined} */
	operator(op, operands) {
		const { program } = this
		const types = operands.map((o) =>
			o.v === 'value' ? o.type : o.v === 'number' || o.v === 'string' ? UINT : undefined,
		)
		const custom = types.find((type) => type?.k === 'udvt')
		if (!custom && types.every((type) => type !== undefined)) return undefined
		const files = custom ? [custom.decl.file] : [...program.units.keys()]
		/** @type {Node[]} */
		const options = []
		for (const file of files) {
			for (const directive of program.unit(file).using) {
				if (!directive.functions || !directive.target) continue
				const target = program.resolveType(directive.target, { file })
				if (custom && program.identity(target) !== program.identity(custom)) continue
				for (const f of directive.functions) {
					if (f.operator !== op) continue
					options.push(...program.lookupPath({ file }, f.path).filter((d) => d.params?.length === operands.length))
				}
			}
		}
		if (options.length === 0) return undefined
		this.record('call', options, custom !== undefined && options.length === 1)
		return custom && options[0] ? this.result(program.returnTypes(options[0])) : UNKNOWN
	}
	/** @param {Node} node @param {Env} env @returns {Value} */
	index(node, env) {
		const object = this.expr(node.object, env)
		for (const expr of node.exprs) this.expr(expr, env)
		if (object.v === 'type') {
			const length = node.exprs[0] ? this.program.arrayLength(node.exprs[0], this.scope) : undefined
			return { v: 'type', type: { k: 'array', base: object.type, length } }
		}
		if (object.v !== 'value' || !object.type) return UNKNOWN
		if (node.slice) return object
		const { type } = object
		if (type.k === 'array') return typed(type.base)
		if (type.k === 'mapping') return typed(type.value)
		return typed(elementary('bytes1'))
	}
	/** @param {Type[]} types @returns {Value} */
	result(types) {
		return types.length === 1 ? typed(types[0]) : { v: 'tuple', items: types.map(typed) }
	}
	/** @param {Node} node @param {Env} env @returns {Value} */
	call(node, env) {
		const args = this.args(node, env)
		const callee = this.expr(node.callee, env, true)
		switch (callee.v) {
			case 'type':
				return typed(callee.type)
			case 'new':
				return typed(callee.type)
			case 'builtin':
				if (callee.decode) return decoded(args[1])
				return callee.type ? typed(callee.type) : NOTHING
			case 'getter':
				return this.result(this.program.getter(callee.decl).outputs.map((o) => o.type))
			case 'functions': {
				const { options, sure } = this.select(callee.decls, args, node.names)
				this.reference(callee, options, sure)
				return this.commonResult(options)
			}
			case 'declared':
				return this.commonResult(this.select(callee.decls, args, node.names).options)
			case 'mixed': {
				const { options, sure } = this.select(callee.decls, args, node.names)
				const internal = options.filter((d) => callee.internal.includes(d))
				this.record('call', internal, sure && internal.length === options.length)
				return this.commonResult(options)
			}
			case 'signals': {
				const errors = callee.decls.filter((/** @type {Node} */ d) => d.t === 'Error')
				const { options, sure } = this.select(errors, args, node.names)
				this.record('error', options, sure)
				return NOTHING
			}
			case 'bound': {
				const own = this.select(callee.own, args, node.names)
				const attached = this.select(callee.attached, [callee.receiver, ...args], node.names, 1)
				const options = [...own.options, ...attached.options]
				const internal = attached.options.filter(isInternal)
				this.record('call', internal, callee.certain && options.length === 1)
				return this.commonResult(options)
			}
			case 'value':
				return callee.type?.k === 'fn' ? this.result(callee.type.returns) : callee.lowLevel ? LOW_LEVEL : UNKNOWN
			default:
				throw new Unsupported(`cannot call ${callee.v}`, this.scope.file, node.pos)
		}
	}
	/** @param {Node[]} options */
	commonResult(options) {
		const [first, ...rest] = options.map((d) => this.program.returnTypes(d))
		if (!first) return UNKNOWN
		const key = (/** @type {Type[]} */ types) => types.map((t) => this.program.identity(t)).join()
		return rest.every((types) => key(types) === key(first)) ? this.result(first) : UNKNOWN
	}
	/**
	 * Overload resolution. The program is assumed to be valid, so a single candidate with the right
	 * number of arguments is the answer.
	 * @param {Node[]} decls @param {Value[]} args @param {string[]} [names] @param {number} [bound] leading args that are never named
	 */
	select(decls, args, names, bound = 0) {
		let options = decls.filter((d) => d.params.length === args.length)
		if (names)
			options = options.filter((d) => names.every((n) => d.params.some((/** @type {Node} */ p) => p.name === n)))
		if (options.length > 1) {
			options = options.filter((d) => {
				const types = this.program.paramTypes(d)
				return args.every((arg, i) => {
					const name = names?.[i - bound]
					const at =
						i < bound || name === undefined ? i : d.params.findIndex((/** @type {Node} */ p) => p.name === name)
					return this.fits(arg, /** @type {Type} */ (types[at])) !== false
				})
			})
		}
		// With no match the inference is wrong somewhere: keep every declaration as a possibility.
		return options.length > 0 ? { options, sure: options.length === 1 } : { options: decls, sure: false }
	}
	/** Whether a value converts implicitly to a type. Undefined when not known. @param {Value} value @param {Type} to @returns {boolean | undefined} */
	fits(value, to) {
		if (value.v === 'number') return numberFits(value.node, to)
		if (value.v === 'string') return stringFits(value.node, to)
		if (value.v !== 'value' || !value.type) return undefined
		const from = value.type
		const { program } = this
		if (program.identity(from) === program.identity(to)) {
			return from.k !== 'elem' || !to.payable || from.payable === true
		}
		if (from.k === 'contract' && to.k === 'contract') return program.derivesFrom(from.decl, to.decl)
		if (from.k === 'elem' && to.k === 'elem') {
			const [a, b] = [integerRange(from), integerRange(to)]
			if (a && b) return a[0] >= b[0] && a[1] <= b[1]
			const [m, n] = [/^bytes(\d+)$/.exec(from.name), /^bytes(\d+)$/.exec(to.name)]
			if (m && n) return Number(m[1]) <= Number(n[1])
			return false
		}
		// Array references convert only when their element types are equal.
		return from.k === to.k && from.k === 'fn' ? undefined : false
	}
}

/** Functions that run in the caller's context, so that their body counts. @param {Node} decl */
const isInternal = (decl) =>
	!decl.owner ||
	(decl.owner.kind === 'library'
		? decl.visibility !== 'public' && decl.visibility !== 'external'
		: decl.visibility !== 'external')

/** @param {Type | undefined} type @param {string} name @returns {Value} */
const builtinMember = (type, name) => {
	if (type?.k === 'elem' && type.name === 'address') {
		if (name in ADDRESS_MEMBERS) return typed(ADDRESS_MEMBERS[name])
		if (name === 'call' || name === 'delegatecall' || name === 'staticcall') return { ...UNKNOWN, lowLevel: true }
		if (name === 'send') return { v: 'builtin', type: BOOL }
		return { v: 'builtin', type: undefined }
	}
	if (type?.k === 'array' && name === 'push') return { v: 'builtin', type: type.base }
	if (type && name === 'length') return typed(UINT)
	if (type?.k === 'fn') return typed(name === 'selector' ? BYTES4 : name === 'address' ? ADDRESS : undefined)
	return UNKNOWN
}

/** Result of `abi.decode(data, (T, U))`. @param {Value | undefined} types @returns {Value} */
const decoded = (types) => {
	if (types?.v === 'type') return typed(types.type)
	if (types?.v !== 'tuple') return UNKNOWN
	return {
		v: 'tuple',
		items: types.items.map((/** @type {Value} */ item) => (item.v === 'type' ? typed(item.type) : UNKNOWN)),
	}
}

/** @param {string} op @param {Value} left @param {Value} right @returns {Value} */
const arithmeticResult = (op, left, right) => {
	if (op === '<<' || op === '>>' || op === '**') return left.v === 'number' ? typed(UINT) : left
	const [a, b] = [left.v === 'value' ? left.type : undefined, right.v === 'value' ? right.type : undefined]
	if (left.v === 'number') return right
	if (right.v === 'number') return left
	if (!a || !b) return UNKNOWN
	const [ra, rb] = [integerRange(a), integerRange(b)]
	return ra && rb && ra[0] >= rb[0] && ra[1] <= rb[1] ? right : left
}

/** @param {Node | undefined} node @param {Type} to @returns {boolean | undefined} */
const numberFits = (node, to) => {
	if (to.k !== 'elem') return false
	const range = integerRange(to)
	if (!range) {
		if (to.name === 'address') return node ? /^0x[0-9a-fA-F]{40}$/.test(node.text) : false
		return to.name.startsWith('bytes') && to.name !== 'bytes' ? undefined : false
	}
	if (!node || node.unit) return undefined
	const digits = node.text.replaceAll('_', '')
	return /^(?:0x[0-9a-fA-F]+|\d+)$/.test(digits) ? BigInt(digits) <= range[1] : undefined
}

/** @param {Node} node @param {Type} to @returns {boolean | undefined} */
const stringFits = (node, to) => {
	if (to.k !== 'elem') return false
	if (to.name === 'bytes' || to.name === 'string') return true
	const size = /^bytes(\d+)$/.exec(to.name)
	if (!size) return false
	const value = stringValue(node.text)
	return value === undefined || /[^\x20-\x7e]/.test(value) ? undefined : value.length <= Number(size[1])
}

/**
 * References made by one function, constructor or modifier.
 * @param {Program} program @param {Node} decl @returns {Ref[]}
 */
const refsOfCallable = (program, decl) => {
	const walker = new Walker(program, program.scopeOf(decl))
	const unit = program.unit(decl.file)
	const env = walker.bind([...decl.params, ...decl.returns])
	for (const modifier of decl.modifiers) {
		if (modifier.args) for (const arg of parseArguments(unit, modifier.args)) walker.expr(arg, env)
		const found = program.lookupPath(walker.scope, modifier.path)[0]
		if (found?.t === 'Modifier') walker.record('call', [found], true, modifier.path.length > 1 ? 'static' : 'virtual')
		else if (found?.t !== 'Contract') throw new Unsupported('cannot resolve modifier', decl.file, modifier.pos)
	}
	if (decl.body) walker.statement(parseBody(unit, decl.body), env)
	return walker.refs
}

/** References made while creating a contract, outside of constructor bodies. @param {Program} program @param {Node} contract */
const refsOfCreation = (program, contract) => {
	const walker = new Walker(program, program.scopeOf(contract))
	const env = { vars: new Map() }
	for (const member of contract.members) {
		if (member.t === 'Variable' && member.value && !member.constant) walker.expr(member.value, env)
	}
	for (const base of contract.bases) {
		if (base.args) for (const arg of parseArguments(program.unit(contract.file), base.args)) walker.expr(arg, env)
	}
	return walker.refs
}

/**
 * Errors and events reachable from a contract's constructor and external interface.
 * @param {Program} program @param {Node} contract
 * @param {Node[]} entryPoints external functions, fallback and receive
 * @returns {{ errors: Set<Node>, events: Set<Node>, gap?: Node }} `gap` names a signal that only the upper bound has
 */
export const usageOf = (program, contract, entryPoints) => {
	const { refs: known } = program
	/** @param {Node} decl @param {() => Ref[]} compute @returns {Ref[]} */
	const refsOf = (decl, compute) =>
		memo(known, decl, () => {
			if (!program.problems) return compute()
			try {
				return compute()
			} catch (error) {
				program.problems.push(error instanceof Error ? error.message : String(error))
				return []
			}
		})
	const line = program.linearize(contract)
	const roots = [...entryPoints]
	/** @type {Ref[]} */
	const creation = []
	for (const base of line) {
		creation.push(...refsOf(base, () => refsOfCreation(program, base)))
		const initializer = base.members.find((/** @type {Node} */ m) => m.kind === 'constructor')
		if (initializer) roots.push(initializer)
	}

	/** @param {Node} decl @param {Node} [from] */
	const resolveVirtual = (decl, from) => {
		if (!from && !decl.virtual && decl.owner?.kind !== 'interface') return decl
		const key = program.overrideKey(decl)
		for (const base of from ? line.slice(line.indexOf(from) + 1) : line) {
			for (const member of program.members(base).get(decl.name) ?? []) {
				if (member.t !== decl.t || (from && !member.body) || program.overrideKey(member) !== key) continue
				return member
			}
		}
		return decl
	}
	/** @param {boolean} all whether to follow uncertain references */
	const reach = (all) => {
		const errors = new Set()
		const events = new Set()
		const seen = new Set(roots)
		const queue = [...roots]
		/** @param {Ref[]} refs */
		const follow = (refs) => {
			for (const ref of refs) {
				if (!ref.sure && !all) continue
				for (const option of ref.options) {
					if (ref.what === 'error') errors.add(option)
					else if (ref.what === 'event') events.add(option)
					else {
						const target = ref.mode === 'static' || !option.owner ? option : resolveVirtual(option, ref.from)
						if (!seen.has(target)) {
							seen.add(target)
							queue.push(target)
						}
					}
				}
			}
		}
		follow(creation)
		for (let decl = queue.pop(); decl; decl = queue.pop()) {
			const current = decl
			follow(refsOf(current, () => refsOfCallable(program, current)))
		}
		return { errors, events }
	}
	const upper = reach(true)
	const lower = reach(false)
	// Signals declared in the hierarchy are always listed, so doubt about them is harmless.
	const doubtful = (/** @type {Set<Node>} */ high, /** @type {Set<Node>} */ low) =>
		[...high].find((signal) => !low.has(signal) && !line.includes(signal.owner))
	return { ...upper, gap: doubtful(upper.errors, lower.errors) ?? doubtful(upper.events, lower.events) }
}
