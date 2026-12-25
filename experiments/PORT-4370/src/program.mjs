/**
 * Name resolution, types, inheritance and constant evaluation over a closed set of parsed files.
 *
 * Everything is computed on demand and memoized per program. A program is immutable:
 * an edit builds a new one from the same parsed units, minus the changed file.
 */
import { Unsupported } from './lexer.mjs'

/** @typedef {import('./parser.mjs').Node} Node */
/** @typedef {import('./parser.mjs').Unit} Unit */
/** @typedef {{ file: string, contract?: Node }} Scope */
/** @typedef {{ k: string, [key: string]: any }} Type */

const TYPE_DECLS = new Set(['Contract', 'Struct', 'Enum', 'ValueType'])

/** @type {Map<string, Type>} */
const elementaryTypes = new Map()
/** @param {string} name @param {boolean} [payable] @returns {Type} */
export const elementary = (name, payable = false) => {
	const key = payable ? 'address payable' : name
	let type = elementaryTypes.get(key)
	if (!type) {
		type = { k: 'elem', name, payable }
		elementaryTypes.set(key, type)
	}
	return type
}

/** @template K, V @param {Map<K, V>} map @param {K} key @param {() => V} compute @returns {V} */
export const memo = (map, key, compute) => {
	const known = map.get(key)
	if (known !== undefined) return known
	const value = compute()
	map.set(key, value)
	return value
}

/** @param {Node} decl */
export const canonicalName = (decl) => (decl.owner ? `${decl.owner.name}.${decl.name}` : decl.name)

export class Program {
	/**
	 * @param {Map<string, Unit>} units
	 * @param {Map<string, string[]>} importTargets resolved path of each import directive, in order, by file
	 */
	constructor(units, importTargets) {
		this.units = units
		this.importTargets = importTargets
		/** Source order as solc assigns AST ids: files by path, then position. @type {Map<string, number>} */
		this.fileRank = new Map([...units.keys()].sort(byteOrder).map((file, i) => [file, i]))
		/** @type {Map<string, Map<string, Node[]>>} */
		this.own = new Map()
		/** @type {Map<string, Map<string, Node[]>>} */
		this.fileLookups = new Map()
		/** @type {Map<Node, Map<string, Node[]>>} */
		this.memberTables = new Map()
		/** @type {Map<Node, Node[]>} */
		this.linearizations = new Map()
		/** @type {Map<Node, Node[]>} */
		this.directBases = new Map()
		/** @type {Map<Node, Type>} */
		this.types = new Map()
		/** @type {Map<Node, string>} */
		this.signatures = new Map()
		/** References each body makes. Filled by `usage.mjs`. @type {Map<Node, any[]>} */
		this.refs = new Map()
		/** @type {Map<string, Node>} */
		this.modules = new Map()
		/** Set to collect errors in bodies instead of throwing, for editor previews. @type {string[] | undefined} */
		this.problems = undefined
	}

	/** @param {string} file @returns {Unit} */
	unit(file) {
		return /** @type {Unit} */ (this.units.get(file))
	}
	/** @param {Node} decl @returns {Scope} */
	scopeOf(decl) {
		return { file: decl.file, contract: decl.t === 'Contract' ? decl : decl.owner }
	}
	/** Orders declarations by solc AST id. @param {Node} a @param {Node} b */
	compareIds(a, b) {
		const files = /** @type {number} */ (this.fileRank.get(a.file)) - /** @type {number} */ (this.fileRank.get(b.file))
		return files !== 0 ? files : a.pos - b.pos
	}

	// Names

	/** @param {string} file */
	ownDeclarations(file) {
		return memo(this.own, file, () => groupByName(this.unit(file).decls))
	}
	/**
	 * Declarations a name refers to at file level, following imports.
	 * @param {string} file @param {string} name @returns {Node[]}
	 */
	lookupFile(file, name) {
		const table = memo(this.fileLookups, file, () => new Map())
		const known = table.get(name)
		if (known) return known
		// Claimed before the walk so that import cycles terminate.
		/** @type {Node[]} */
		const result = []
		table.set(name, result)
		const found = new Set()
		const seen = new Set()
		const stack = [file]
		while (stack.length > 0) {
			const current = /** @type {string} */ (stack.pop())
			if (seen.has(current)) continue
			seen.add(current)
			for (const decl of this.ownDeclarations(current).get(name) ?? []) found.add(decl)
			const targets = /** @type {string[]} */ (this.importTargets.get(current))
			this.unit(current).imports.forEach((directive, i) => {
				const target = /** @type {string} */ (targets[i])
				if (directive.symbols) {
					for (const symbol of directive.symbols) {
						if (symbol.alias !== name) continue
						for (const decl of this.lookupFile(target, symbol.name)) found.add(decl)
					}
				} else if (directive.unitAlias !== undefined) {
					if (directive.unitAlias === name) found.add(this.moduleOf(target))
				} else stack.push(target)
			})
		}
		result.push(...found)
		return result
	}
	/** @param {string} file @returns {Node} */
	moduleOf(file) {
		return memo(this.modules, file, () => ({ t: 'Module', pos: 0, target: file, name: '' }))
	}
	/** @param {Node} contract */
	members(contract) {
		return memo(this.memberTables, contract, () => groupByName(contract.members))
	}
	/**
	 * Members visible under a name inside a contract, own first and then by linearization.
	 * @param {Node} contract @param {string} name
	 */
	lookupContract(contract, name) {
		/** @type {Node[]} */
		const found = []
		for (const base of this.linearize(contract)) {
			for (const member of this.members(base).get(name) ?? []) {
				if (base === contract || isInherited(member)) found.push(member)
			}
		}
		return found
	}
	/** @param {Scope} scope @param {string} name */
	lookup(scope, name) {
		if (scope.contract) {
			const members = this.lookupContract(scope.contract, name)
			if (members.length > 0) return members
		}
		return this.lookupFile(scope.file, name)
	}
	/** Declarations named by a dotted path. @param {Scope} scope @param {string[]} path */
	lookupPath(scope, path) {
		let found = this.lookup(scope, /** @type {string} */ (path[0]))
		for (let i = 1; i < path.length; i++) {
			const container = found[0]
			if (found.length !== 1 || !container) return []
			const name = /** @type {string} */ (path[i])
			if (container.t === 'Module') found = this.lookupFile(container.target, name)
			else if (container.t === 'Contract') found = this.lookupContract(container, name)
			else return []
		}
		return found
	}

	// Inheritance

	/** @param {Node} contract @returns {Node[]} */
	bases(contract) {
		return memo(this.directBases, contract, () =>
			contract.bases.map((/** @type {{ path: string[], pos: number }} */ base) => {
				const found = this.lookupPath({ file: contract.file }, base.path)
				if (found.length !== 1 || found[0]?.t !== 'Contract') {
					throw new Unsupported(`cannot resolve base ${base.path.join('.')}`, contract.file, base.pos)
				}
				return found[0]
			}),
		)
	}
	/** C3 linearization from most derived to most basic. @param {Node} contract @returns {Node[]} */
	linearize(contract) {
		const known = this.linearizations.get(contract)
		if (known) {
			if (known.length === 0) throw new Unsupported('inheritance cycle', contract.file, contract.pos)
			return known
		}
		this.linearizations.set(contract, [])
		const bases = this.bases(contract)
		/** @type {Node[][]} */
		const lists = [[contract, ...bases.slice().reverse()]]
		for (const base of bases) lists.unshift(this.linearize(base).slice())
		const result = []
		for (;;) {
			const pending = lists.filter((list) => list.length > 0)
			if (pending.length === 0) break
			const next = pending
				.map((list) => list[0])
				.find((head) => pending.every((list) => list.indexOf(/** @type {Node} */ (head), 1) < 1))
			if (!next) throw new Unsupported('impossible linearization', contract.file, contract.pos)
			result.push(next)
			for (const list of pending) if (list[0] === next) list.shift()
		}
		this.linearizations.set(contract, result)
		return result
	}
	/** @param {Node} contract @param {Node} base */
	derivesFrom(contract, base) {
		return this.linearize(contract).includes(base)
	}

	// Types

	/** @param {Node} node @param {Scope} scope @returns {Type} */
	resolveType(node, scope) {
		return memo(this.types, node, () => this.computeType(node, scope))
	}
	/** @param {Node} node @param {Scope} scope @returns {Type} */
	computeType(node, scope) {
		switch (node.t) {
			case 'Elementary':
				return elementary(node.name, node.payable)
			case 'Mapping':
				return {
					k: 'mapping',
					key: this.resolveType(node.key, scope),
					keyName: node.keyName,
					value: this.resolveType(node.value, scope),
					valueName: node.valueName,
				}
			case 'Array':
				return {
					k: 'array',
					base: this.resolveType(node.base, scope),
					length: node.length ? this.arrayLength(node.length, scope) : undefined,
				}
			case 'FunctionType':
				return {
					k: 'fn',
					params: node.params.map((/** @type {Node} */ p) => this.resolveType(p.type, scope)),
					returns: node.returns.map((/** @type {Node} */ p) => this.resolveType(p.type, scope)),
					visibility: node.visibility,
					mutability: node.mutability,
					node,
				}
			default: {
				const found = this.lookupPath(scope, node.path)
				const decl = found[0]
				if (found.length !== 1 || !decl || !TYPE_DECLS.has(decl.t)) {
					throw new Unsupported(`cannot resolve type ${node.path.join('.')}`, scope.file, node.pos)
				}
				return this.typeOfDeclaration(decl)
			}
		}
	}
	/** @param {Node} decl @returns {Type} */
	typeOfDeclaration(decl) {
		return memo(this.types, decl, () => {
			if (decl.t === 'Contract') return { k: 'contract', decl }
			if (decl.t === 'Struct') return { k: 'struct', decl }
			if (decl.t === 'Enum') return { k: 'enum', decl }
			return { k: 'udvt', decl, under: this.resolveType(decl.underlying, this.scopeOf(decl)) }
		})
	}
	/** @param {Type} struct @returns {{ name: string, type: Type }[]} */
	fields(struct) {
		const scope = this.scopeOf(struct.decl)
		return struct.decl.fields.map((/** @type {{ name: string, type: Node }} */ field) => ({
			name: field.name,
			type: this.resolveType(field.type, scope),
		}))
	}
	/** @param {Node} node @param {Scope} scope */
	arrayLength(node, scope) {
		const { value } = this.evaluate(node, scope, 0)
		if (value <= 0n) throw new Unsupported('array length is not positive', scope.file, node.pos)
		return value
	}
	/**
	 * Evaluates an integer constant expression. `typed` marks values that passed through a declared
	 * integer type, where solc truncates division instead of keeping a rational.
	 * @param {Node} node @param {Scope} scope @param {number} depth
	 * @returns {{ value: bigint, typed: boolean }}
	 */
	evaluate(node, scope, depth) {
		const fail = () => new Unsupported('constant expression is not modeled', scope.file, node.pos)
		if (depth > 32) throw fail()
		if (node.t === 'Number' && !node.unit) {
			const digits = node.text.replaceAll('_', '')
			if (/^(?:0[xX][0-9a-fA-F]+|[1-9]\d*|0)$/.test(digits)) return { value: BigInt(digits), typed: false }
			const scientific = /^(\d+)[eE](\d{1,3})$/.exec(digits)
			if (scientific)
				return {
					value: BigInt(/** @type {string} */ (scientific[1])) * 10n ** BigInt(/** @type {string} */ (scientific[2])),
					typed: false,
				}
			throw fail()
		}
		if (node.t === 'Tuple' && node.items.length === 1 && node.items[0]) {
			return this.evaluate(node.items[0], scope, depth + 1)
		}
		if (node.t === 'Id' || node.t === 'Member') {
			const path = memberPath(node)
			const found = path ? this.lookupPath(scope, path) : []
			const decl = found[0]
			if (found.length !== 1 || decl?.t !== 'Variable' || !decl.constant || !decl.value) throw fail()
			const type = this.resolveType(decl.type, this.scopeOf(decl))
			const range = integerRange(type)
			const { value } = this.evaluate(decl.value, this.scopeOf(decl), depth + 1)
			if (!range || value < range[0] || value > range[1]) throw fail()
			return { value, typed: true }
		}
		if (node.t === 'Binary') {
			const left = this.evaluate(node.left, scope, depth + 1)
			const right = this.evaluate(node.right, scope, depth + 1)
			const typed = left.typed || right.typed
			const [a, b] = [left.value, right.value]
			const value = arithmetic(node.op, a, b, typed)
			if (value === undefined || value < 0n || value >= 1n << 256n) throw fail()
			return { value, typed }
		}
		throw fail()
	}

	// Signatures

	/** Name a type has in ABI `internalType`. @param {Type} type @returns {string} */
	internalName(type) {
		switch (type.k) {
			case 'elem':
				return type.payable ? 'address payable' : type.name
			case 'contract':
				return `contract ${type.decl.name}`
			case 'struct':
				return `struct ${canonicalName(type.decl)}`
			case 'enum':
				return `enum ${canonicalName(type.decl)}`
			case 'udvt':
				return canonicalName(type.decl)
			case 'array':
				return `${this.internalName(type.base)}[${type.length ?? ''}]`
			case 'fn': {
				const list = (/** @type {Type[]} */ types) => types.map((t) => this.internalName(t)).join(',')
				if (type.params.some(isReference) || type.returns.some(isReference)) {
					throw new Unsupported('function type with reference parameters')
				}
				const mutability = type.mutability === 'nonpayable' ? '' : ` ${type.mutability}`
				const visibility = type.visibility === 'external' ? ' external' : ''
				const returns = type.returns.length > 0 ? ` returns (${list(type.returns)})` : ''
				return `function (${list(type.params)})${mutability}${visibility}${returns}`
			}
			default:
				throw new Unsupported(`no external name for ${type.k}`)
		}
	}
	/**
	 * Name a type has in a function signature. Libraries use source names for structs, enums and contracts.
	 * @param {Type} type @param {boolean} library @param {Node[]} [within] @returns {string}
	 */
	signatureType(type, library, within = []) {
		switch (type.k) {
			case 'elem':
				return type.name
			case 'contract':
				return library ? type.decl.name : 'address'
			case 'enum':
				return library ? canonicalName(type.decl) : 'uint8'
			case 'udvt':
				return this.signatureType(type.under, library)
			case 'array':
				return `${this.signatureType(type.base, library, within)}[${type.length ?? ''}]`
			case 'fn':
				if (type.visibility !== 'external') throw new Unsupported('internal function type in an interface')
				return 'function'
			case 'struct': {
				if (library) return canonicalName(type.decl)
				if (within.includes(type.decl)) throw new Unsupported('recursive struct in an interface')
				const nested = [...within, type.decl]
				return `(${this.fields(type)
					.map((field) => this.signatureType(field.type, false, nested))
					.join(',')})`
			}
			default:
				throw new Unsupported(`${type.k} in an interface`)
		}
	}
	/**
	 * Key that identifies a callable for overriding. It also covers types that have no external signature.
	 * @param {Node} decl
	 */
	overrideKey(decl) {
		return memo(this.signatures, decl, () => {
			if (decl.t === 'Modifier') return `modifier ${decl.name}`
			if (decl.t === 'Function' && decl.kind !== 'function') return decl.kind
			const types = decl.t === 'Variable' ? this.getter(decl).inputs.map((input) => input.type) : this.paramTypes(decl)
			return `${decl.name}(${types.map((type) => this.identity(type)).join(',')})`
		})
	}
	/** Structural identity of a type, ignoring data location. @param {Type} type @returns {string} */
	identity(type) {
		if (type.k === 'elem') return type.name
		if (type.k === 'array') return `${this.identity(type.base)}[${type.length ?? ''}]`
		if (type.k === 'mapping') return `mapping(${this.identity(type.key)}=>${this.identity(type.value)})`
		if (type.k === 'fn') {
			return `fn(${type.params.map((/** @type {Type} */ t) => this.identity(t))})${type.visibility}${type.mutability}(${type.returns.map((/** @type {Type} */ t) => this.identity(t))})`
		}
		return `${type.k}:${type.decl.file}:${type.decl.pos}`
	}
	/** @param {Node} decl @returns {Type[]} */
	paramTypes(decl) {
		const scope = this.scopeOf(decl)
		return decl.params.map((/** @type {Node} */ p) => this.resolveType(p.type, scope))
	}
	/** @param {Node} decl @returns {Type[]} */
	returnTypes(decl) {
		const scope = this.scopeOf(decl)
		return decl.returns.map((/** @type {Node} */ p) => this.resolveType(p.type, scope))
	}
	/** Accessor that solc generates for a public state variable. @param {Node} variable */
	getter(variable) {
		/** @type {{ name: string, type: Type }[]} */
		const inputs = []
		let type = this.resolveType(variable.type, this.scopeOf(variable))
		let name = ''
		for (;;) {
			if (type.k === 'mapping') {
				inputs.push({ name: type.keyName, type: type.key })
				name = type.valueName
				type = type.value
			} else if (type.k === 'array') {
				inputs.push({ name: '', type: elementary('uint256') })
				type = type.base
			} else break
		}
		const outputs =
			type.k === 'struct'
				? this.fields(type).filter((field) => field.type.k !== 'mapping' && field.type.k !== 'array')
				: [{ name, type }]
		return { inputs, outputs }
	}
}

/** @param {string} a @param {string} b */
export const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** @param {Node[]} decls */
const groupByName = (decls) => {
	/** @type {Map<string, Node[]>} */
	const table = new Map()
	for (const decl of decls) {
		if (!decl.name) continue
		const group = table.get(decl.name)
		if (group) group.push(decl)
		else table.set(decl.name, [decl])
	}
	return table
}

/** Whether a member of a base contract is in scope in a derived one. @param {Node} member */
const isInherited = (member) =>
	!(member.visibility === 'private' && (member.t === 'Function' || member.t === 'Variable'))

/** @param {Type} type */
export const isReference = (type) =>
	type.k === 'array' ||
	type.k === 'struct' ||
	type.k === 'mapping' ||
	(type.k === 'elem' && (type.name === 'bytes' || type.name === 'string'))

/** Names of a dotted expression such as `A.B.c`, or undefined. @param {Node} node @returns {string[] | undefined} */
export const memberPath = (node) => {
	if (node.t === 'Id') return [node.name]
	if (node.t !== 'Member') return undefined
	const path = memberPath(node.object)
	path?.push(node.name)
	return path
}

/** @param {Type} type @returns {[bigint, bigint] | undefined} */
export const integerRange = (type) => {
	const match = type.k === 'elem' ? /^(u?)int(\d+)$/.exec(type.name) : null
	if (!match) return undefined
	const bits = BigInt(/** @type {string} */ (match[2]))
	return match[1] ? [0n, (1n << bits) - 1n] : [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n]
}

/** @param {string} op @param {bigint} a @param {bigint} b @param {boolean} typed */
const arithmetic = (op, a, b, typed) => {
	switch (op) {
		case '+':
			return a + b
		case '-':
			return a - b
		case '*':
			return a * b
		case '/':
			return b === 0n || (!typed && a % b !== 0n) ? undefined : a / b
		case '%':
			return b === 0n ? undefined : a % b
		case '**':
			return b < 0n || b > 1024n || a > 1n << 256n ? undefined : a ** b
		case '<<':
			return b < 0n || b > 1024n ? undefined : a << b
		case '>>':
			return b < 0n || b > 1024n ? undefined : a >> b
		case '&':
			return a & b
		case '|':
			return a | b
		case '^':
			return a ^ b
		default:
			return undefined
	}
}
