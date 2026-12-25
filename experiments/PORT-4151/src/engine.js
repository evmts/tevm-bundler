/**
 * Incremental Solidity ABI engine: `solc`-identical `abi` and `userdoc` without running `solc`.
 *
 * `artifacts(entry)` has the shape `@tevm/runtime` consumes, plus `exact` and `reasons`. `exact: false` means that
 * the result is a best effort (the source is broken, or a name could not be decided) and `solc` should confirm it.
 * The engine does not type-check bodies, so `solc` stays the authority for diagnostics and bytecode.
 */
import { isElementary, parseUnit } from './parse.js'

/** Lookup tables are keyed by source text, so names such as `constructor` must not hit `Object.prototype`. */
const table = (entries) => Object.assign(Object.create(null), entries)
const UNITS = table({
	wei: 1n,
	gwei: 10n ** 9n,
	ether: 10n ** 18n,
	seconds: 1n,
	minutes: 60n,
	hours: 3600n,
	days: 86400n,
	weeks: 604800n,
})
const el = (n) => ({ k: 'el', n })
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const BUILTIN_MEMBERS = table({
	'msg.sender': 'address',
	'msg.data': 'bytes',
	'msg.value': 'uint256',
	'msg.sig': 'bytes4',
	'tx.origin': 'address',
	'block.timestamp': 'uint256',
	'block.number': 'uint256',
	'block.chainid': 'uint256',
	'block.coinbase': 'address',
})
const BUILTIN_CALLS = table({ keccak256: 'bytes32', sha256: 'bytes32', ecrecover: 'address', blockhash: 'bytes32' })

/**
 * @param {{
 *   readFile: (path: string) => string,
 *   resolveImport: (importer: string, specifier: string) => string,
 *   keccak256: (text: string) => string,
 *   followCalls?: boolean,
 * }} host `followCalls: false` exists only as the ablation control of the test suite.
 */
export const createAbiEngine = ({ readFile, resolveImport, keccak256, followCalls = true }) => {
	/** @type {Map<string, any>} */
	const files = new Map()
	/** @type {Map<string, any>} */
	const results = new Map()
	/** @type {Map<string, string>} */
	const selectors = new Map()
	const stats = { parsed: 0, analyzed: 0, reused: 0 }
	let revision = 0

	const selector = (signature) => {
		let s = selectors.get(signature)
		if (!s) selectors.set(signature, (s = keccak256(signature).slice(0, 10)))
		return s
	}

	/** Give or replace the text of a file, saved or not. */
	const setFile = (path, text) => {
		const before = files.get(path)
		if (before?.text === text) return
		stats.parsed++
		const unit = parseUnit(text)
		const good = before?.good ?? before?.unit
		const retained = good ? retain(unit, good) : []
		adopt(path, unit)
		const fingerprint = `${unit.fingerprint}\u0001${retained.join()}`
		const same = before && before.fingerprint === fingerprint && before.broken === isBroken(unit)
		files.set(path, {
			text,
			// Keep the old declarations when nothing the ABI depends on moved: results that point at them stay valid.
			unit: same ? before.unit : unit,
			problems: unit.problems,
			broken: isBroken(unit),
			good: isBroken(unit) ? good : unit,
			fingerprint,
			retained,
			revision: same ? before.revision : ++revision,
			resolved: same ? before.resolved : new Map(),
		})
	}

	const isBroken = (unit) => unit.problems.length > 0

	/** Carry the last good version of declarations that are being edited into a broken unit. */
	const retain = (unit, good) => {
		const names = []
		const carry = (into, from, broken) => {
			for (const name of broken) {
				if (!name || into.some((m) => m.name === name)) continue
				for (const m of from) {
					if (m.name !== name) continue
					into.push(m)
					names.push(name)
				}
			}
		}
		if (unit.problems.some((x) => x.scope === 'file')) {
			// An open comment swallows the rest of the file.
			carry(
				unit.decls,
				good.decls,
				good.decls.map((x) => x.name),
			)
		}
		carry(unit.decls, good.decls, unit.broken)
		for (const c of unit.decls) {
			if (c.d !== 'contract' || good.decls.includes(c)) continue
			const old = good.decls.find((x) => x.d === 'contract' && x.name === c.name)
			if (!old) continue
			const swallowed = unit.problems.some((x) => x.scope === 'file')
			carry(c.members, old.members, swallowed ? old.members.map((m) => m.name) : c.broken)
		}
		return names
	}

	const adopt = (path, unit) => {
		for (const x of unit.decls) {
			x.file = path
			x.owner = null
			if (x.d !== 'contract') continue
			for (const m of x.members) {
				m.file = path
				m.owner = x
			}
		}
	}

	const load = (path) => {
		if (!files.has(path)) setFile(path, readFile(path))
		return files.get(path)
	}

	/** Files reachable from `entry`, with failures as reasons. */
	const closure = (entry) => {
		const seen = new Map()
		const missing = []
		const stack = [entry]
		while (stack.length > 0) {
			const path = stack.pop()
			if (seen.has(path)) continue
			let file
			try {
				file = load(path)
			} catch (_e) {
				missing.push(path)
				continue
			}
			seen.set(path, file)
			for (const imp of file.unit.imports) {
				let target = file.resolved.get(imp.path)
				if (target === undefined) {
					try {
						target = resolveImport(path, imp.path)
					} catch (_e) {
						target = null
					}
					file.resolved.set(imp.path, target)
				}
				if (target === null) missing.push(imp.path)
				else stack.push(target)
			}
		}
		return { seen, missing }
	}

	/** @param {string} entry */
	const artifacts = (entry) => {
		const { seen, missing } = closure(entry)
		let key = missing.join()
		for (const [path, file] of seen) key += `${path}:${file.revision};`
		const cached = results.get(entry)
		if (cached?.key === key) {
			stats.reused++
			return cached.result
		}
		stats.analyzed++
		const reasons = new Set(missing.map((m) => `unresolved import ${m}`))
		for (const [path, file] of seen) {
			for (const problem of file.problems) reasons.add(`${path}: ${problem.message}`)
			for (const name of file.retained) reasons.add(`${path}: kept the last good ${name}`)
		}
		const world = createWorld(seen, reasons, selector, followCalls)
		const out = Object.create(null)
		const contracts = seen.get(entry)?.unit.decls.filter((x) => x.d === 'contract') ?? []
		for (const c of contracts.sort((a, b) => byteOrder(a.name, b.name))) {
			out[c.name] = { contractName: c.name, abi: world.abi(c), userdoc: world.userdoc(c), evm: undefined }
		}
		const result = { artifacts: { ...out }, exact: reasons.size === 0, reasons: [...reasons], files: [...seen.keys()] }
		results.set(entry, { key, result })
		return result
	}

	return { setFile, artifacts, stats }
}

/** Name resolution, types, inheritance and call graph over one closed set of files. */
const createWorld = (files, reasons, selector, followCalls) => {
	const memo = (fn) => {
		const cache = new Map()
		return (key) => {
			if (!cache.has(key)) cache.set(key, fn(key))
			return cache.get(key)
		}
	}

	// ---- scopes ----
	/** @type {Map<string, Map<string, any[]>>} */
	const fileScopes = new Map()
	const inFile = (path, name, visiting = new Set()) => {
		let scope = fileScopes.get(path)
		if (!scope) fileScopes.set(path, (scope = new Map()))
		const known = scope.get(name)
		if (known) return known
		const file = files.get(path)
		const step = `${path}\u0000${name}`
		if (!file || visiting.has(step)) return []
		visiting.add(step)
		const found = new Set(file.unit.decls.filter((x) => x.name === name))
		for (const imp of file.unit.imports) {
			const target = file.resolved.get(imp.path)
			if (!target) continue
			if (imp.alias) {
				if (imp.alias === name) found.add({ d: 'module', file: target, name })
			} else if (imp.names) {
				for (const [from, to] of imp.names)
					if (to === name) for (const x of inFile(target, from, visiting)) found.add(x)
			} else for (const x of inFile(target, name, visiting)) found.add(x)
		}
		const list = [...found]
		// A partial answer from inside an import cycle must not be remembered.
		if (visiting.values().next().value === step) scope.set(name, list)
		return list
	}

	const linearizing = new Set()
	const linearize = memo((c) => {
		if (linearizing.has(c)) {
			reasons.add(`${c.name} inherits from itself`)
			return [c]
		}
		linearizing.add(c)
		const order = mergeBases(c)
		linearizing.delete(c)
		return order
	})
	/** C3 linearization, most derived first. */
	const mergeBases = (c) => {
		const lists = [[c]]
		for (const base of c.bases) {
			const b = lookupPath(base.path, { file: c.file, contract: null })[0]
			if (b?.d !== 'contract' || b === c) {
				reasons.add(`unresolved base ${base.path.join('.')} of ${c.name}`)
				continue
			}
			lists[lists.length - 1].splice(1, 0, b)
			lists.unshift([...linearize(b)])
		}
		const out = []
		for (;;) {
			const live = lists.filter((l) => l.length > 0)
			if (live.length === 0) return out
			const next = live.find((l) => !live.some((o) => o.indexOf(l[0]) > 0))
			if (!next) {
				reasons.add(`no linearization of ${c.name}`)
				return out.length > 0 ? out : [c]
			}
			const head = next[0]
			out.push(head)
			for (const l of live) if (l[0] === head) l.shift()
		}
	}

	const inContract = (c, name) => {
		const found = []
		for (const k of linearize(c)) {
			for (const m of k.members) if (m.name === name && m.d !== 'constructor') found.push(m)
		}
		return found
	}
	const lookup = (name, ctx) => {
		if (ctx.contract) {
			const found = inContract(ctx.contract, name)
			if (found.length > 0) return found
		}
		return inFile(ctx.file, name)
	}
	const memberOf = (x, name) =>
		x.d === 'module' ? inFile(x.file, name) : x.d === 'contract' ? inContract(x, name) : []
	const lookupPath = (path, ctx) => {
		let found = lookup(path[0], ctx)
		for (let i = 1; i < path.length; i++) found = found[0] ? memberOf(found[0], path[i]) : []
		return found
	}
	const ctxOf = (x) => ({ file: x.file, contract: x.owner ?? (x.d === 'contract' ? x : null) })

	// ---- types ----
	const resolveType = (t, ctx) => {
		if (t.k === 'el') return t
		if (t.k === 'map') {
			return {
				k: 'map',
				key: resolveType(t.key, ctx),
				keyName: t.keyName,
				valName: t.valName,
				val: resolveType(t.val, ctx),
			}
		}
		if (t.k === 'arr') {
			let len = null
			if (t.len) {
				len = evaluate(t.len, ctx)
				if (len === null) reasons.add(`array length ${t.len.join(' ')} is not a plain constant`)
			}
			return { k: 'arr', base: resolveType(t.base, ctx), len, fixed: !!t.len }
		}
		if (t.k === 'fn') {
			const list = (params) => params.map((q) => ({ ...q, type: resolveType(q.type, ctx) }))
			return { ...t, params: list(t.params), returns: list(t.returns) }
		}
		const x = lookupPath(t.p, ctx)[0]
		if (x && (x.d === 'struct' || x.d === 'enum' || x.d === 'udvt' || x.d === 'contract')) return { k: x.d, x }
		reasons.add(`unresolved type ${t.p.join('.')}`)
		return { k: 'unknown', n: t.p.join('.') }
	}
	const typed = (list, x) => {
		const ctx = ctxOf(x)
		return list.map((q) => ({ ...q, type: resolveType(q.type, ctx) }))
	}
	const paramsOf = memo((f) => typed(f.params, f))
	const returnsOf = memo((f) => typed(f.returns, f))
	const membersOf = memo((s) => {
		if (!containsItself(s)) return typed(s.members, s)
		reasons.add(`struct ${s.name} contains itself`)
		return []
	})
	const containsItself = (s) => {
		const seen = new Set()
		const visit = (x) => {
			if (seen.has(x)) return false
			seen.add(x)
			return x.members.some((m) => {
				let t = m.type
				while (t.k === 'arr' && t.len) t = t.base
				const y = t.k === 'path' && lookupPath(t.p, ctxOf(x))[0]
				return y?.d === 'struct' && (y === s || visit(y))
			})
		}
		return visit(s)
	}
	const varType = memo((v) => resolveType(v.type, ctxOf(v)))
	const underlying = (x) => resolveType(x.base, ctxOf(x))

	/** Integer constant expressions, enough for array lengths. @returns {bigint | null} */
	const evaluate = (tokens, ctx, depth = 0) => {
		let p = 0
		const level = [['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']]
		const stop = () => {
			throw new RangeError('not constant')
		}
		const primary = () => {
			const t = tokens[p++]
			if (t === undefined || depth > 16) return stop()
			if (t === '(') {
				const v = binary(0)
				return tokens[p++] === ')' ? v : stop()
			}
			if (t === '-') return -power()
			if (/^\d/.test(t)) {
				const digits = t.replaceAll('_', '')
				const e = /^(\d+)[eE](\d+)$/.exec(digits)
				const v = e
					? BigInt(e[1]) * 10n ** BigInt(e[2])
					: /^(?:0x[\da-fA-F]+|\d+)$/.test(digits)
						? BigInt(digits)
						: stop()
				return tokens[p] in UNITS ? v * UNITS[tokens[p++]] : v
			}
			if (!/^[\w$]+$/.test(t)) return stop()
			const path = [t]
			while (tokens[p] === '.') {
				path.push(tokens[p + 1])
				p += 2
			}
			const x = lookupPath(path, ctx)[0]
			return (x?.d === 'var' && x.value && evaluate(x.value, ctxOf(x), depth + 1)) ?? stop()
		}
		const power = () => {
			const base = primary()
			if (tokens[p] !== '**') return base
			p++
			const exponent = power()
			return exponent >= 0n && exponent < 1024n ? base ** exponent : stop()
		}
		const binary = (l) => {
			if (l === level.length) return power()
			let a = binary(l + 1)
			while (level[l].includes(tokens[p])) {
				const op = tokens[p++]
				const b = binary(l + 1)
				if (op === '+') a += b
				else if (op === '-') a -= b
				else if (op === '*') a *= b
				else if (op === '|') a |= b
				else if (op === '&') a &= b
				else if (op === '^') a ^= b
				else if (op === '<<') a = b < 1024n ? a << b : stop()
				else if (op === '>>') a >>= b
				else if (b === 0n || (op === '/' && a % b !== 0n)) stop()
				else a = op === '/' ? a / b : a % b
			}
			return a
		}
		try {
			const v = binary(0)
			return typeof v === 'bigint' && p === tokens.length ? v : null
		} catch (e) {
			if (e instanceof RangeError) return null
			throw e
		}
	}

	const qualified = (x) => (x.owner ? `${x.owner.name}.${x.name}` : x.name)
	const functionType = (t, show) => {
		const list = (params) => params.map((q) => show(q.type)).join(',')
		const mut = t.mut === 'nonpayable' ? '' : ` ${t.mut}`
		const returns = t.returns.length > 0 ? ` returns (${list(t.returns)})` : ''
		return `function (${list(t.params)})${mut}${t.vis === 'external' ? ' external' : ''}${returns}`
	}
	const display = (t) => {
		if (t.k === 'el') return t.n
		if (t.k === 'struct' || t.k === 'enum') return `${t.k} ${qualified(t.x)}`
		if (t.k === 'contract') return `contract ${t.x.name}`
		if (t.k === 'udvt') return qualified(t.x)
		if (t.k === 'arr') return `${display(t.base)}[${t.len ?? ''}]`
		if (t.k === 'map') return `mapping(${display(t.key)} => ${display(t.val)})`
		if (t.k === 'fn') return functionType(t, display)
		return t.n
	}
	const canonical = (t) => {
		if (t.k === 'el') return t.n === 'address payable' ? 'address' : t.n
		if (t.k === 'arr') return `${canonical(t.base)}[${t.len ?? ''}]`
		if (t.k === 'map') return `mapping(${canonical(t.key)} => ${canonical(t.val)})`
		if (t.k === 'contract') return t.x.name
		if (t.k === 'fn') return 'function'
		return t.x ? qualified(t.x) : t.n
	}
	const expanding = new Set()
	/** Map over struct members. A struct that reaches itself through a dynamic array has no external encoding. */
	const expand = (x, each) => {
		if (expanding.has(x)) {
			reasons.add(`struct ${x.name} is recursive`)
			return []
		}
		expanding.add(x)
		const out = membersOf(x).map(each)
		expanding.delete(x)
		return out
	}
	/** Type inside an external signature. */
	const wire = (t, lib, loc) => {
		if (lib && loc === 'storage') return `${canonical(t)} storage`
		if (t.k === 'udvt') return lib ? canonical(t) : wire(underlying(t.x), lib, '')
		if (t.k === 'arr') return `${wire(t.base, lib, '')}[${t.len ?? ''}]`
		if (lib) return canonical(t)
		if (t.k === 'enum') return 'uint8'
		if (t.k === 'contract') return 'address'
		if (t.k === 'struct') return `(${expand(t.x, (m) => wire(m.type, lib, ''))})`
		return canonical(t)
	}
	const identity = (t) =>
		t.x ? `${t.k}@${t.x.file}:${t.x.at}` : t.k === 'arr' ? `${identity(t.base)}[${t.len ?? ''}]` : canonical(t)
	const inLibrary = (x) => x.owner?.kind === 'library'
	const internalSignature = memo((f) => `${f.name}(${paramsOf(f).map((q) => identity(q.type))})`)
	const signature = memo((x) => {
		if (x.d === 'var') return `${x.name}(${getter(x).inputs.map((q) => wire(q.type, false, ''))})`
		return `${x.name}(${paramsOf(x).map((q) => wire(q.type, inLibrary(x) && x.d === 'function', q.loc))})`
	})

	// ---- ABI ----
	/** Keys are written in alphabetical order because `solc` serializes them so. */
	const parameter = (q, lib, event) => {
		const out = {}
		const type = (t) => {
			if (t.k === 'arr') return `${type(t.base)}[${t.len ?? ''}]`
			if (t.k === 'struct') {
				out.components = expand(t.x, (m) => parameter(m, lib, false))
				return 'tuple'
			}
			return lib && t.k !== 'udvt' ? canonical(t) : wire(t, false, '')
		}
		const name = type(q.type)
		if (event) out.indexed = q.indexed
		out.internalType = display(q.type)
		out.name = q.name
		out.type = name
		return out
	}
	const getter = (v) => {
		const inputs = []
		let t = varType(v)
		let name = ''
		for (;;) {
			if (t.k === 'map') {
				inputs.push({ type: t.key, name: t.keyName, loc: '' })
				name = t.valName
				t = t.val
			} else if (t.k === 'arr') {
				inputs.push({ type: el('uint256'), name: '', loc: '' })
				t = t.base
			} else break
		}
		const outputs =
			t.k === 'struct'
				? membersOf(t.x).filter((m) => m.type.k !== 'map' && m.type.k !== 'arr')
				: [{ type: t, name, loc: '' }]
		return { inputs, outputs }
	}

	/** Functions and getters reachable from outside, most derived first. */
	const interfaceOf = memo((c) => {
		const seen = new Map()
		for (const k of linearize(c)) {
			for (const m of k.members) {
				const callable =
					(m.d === 'function' && (m.vis === 'public' || m.vis === 'external')) || (m.d === 'var' && m.vis === 'public')
				if (callable && !seen.has(signature(m))) seen.set(signature(m), m)
			}
		}
		return seen
	})
	const special = (c, d) => {
		for (const k of linearize(c)) for (const m of k.members) if (m.d === d) return m
		return undefined
	}

	const abi = (c) => {
		const out = []
		const add = (type, name, order, item) => out.push({ type, name, order, item })
		const ctor = c.abstract ? undefined : c.members.find((m) => m.d === 'constructor')
		if (ctor) {
			add('constructor', '', '', {
				inputs: paramsOf(ctor).map((q) => parameter(q, false, false)),
				stateMutability: ctor.mut,
				type: 'constructor',
			})
		}
		for (const d of ['fallback', 'receive']) {
			const f = special(c, d)
			if (f) add(d, '', '', { stateMutability: f.mut, type: d })
		}
		for (const [sig, m] of interfaceOf(c)) {
			const lib = c.kind === 'library'
			// `solc` leaves state-changing library functions out: only a delegatecall could run them, and only one can pass storage.
			if (
				lib &&
				m.d === 'function' &&
				((m.mut !== 'view' && m.mut !== 'pure') || [...m.params, ...m.returns].some((q) => q.loc === 'storage'))
			) {
				continue
			}
			const io =
				m.d === 'var' ? { ...getter(m), mut: 'view' } : { inputs: paramsOf(m), outputs: returnsOf(m), mut: m.mut }
			add('function', m.name, sig, {
				inputs: io.inputs.map((q) => parameter(q, lib, false)),
				name: m.name,
				outputs: io.outputs.map((q) => parameter(q, lib, false)),
				stateMutability: io.mut,
				type: 'function',
			})
		}
		const { errors, events } = logs(c)
		errors.forEach((x, i) => {
			add('error', x.name, i, {
				inputs: paramsOf(x).map((q) => parameter(q, false, false)),
				name: x.name,
				type: 'error',
			})
		})
		events.forEach((x, i) => {
			add('event', x.name, i, {
				anonymous: x.anonymous,
				inputs: paramsOf(x).map((q) => parameter(q, false, true)),
				name: x.name,
				type: 'event',
			})
		})
		return out
			.sort(
				(a, b) =>
					byteOrder(a.type, b.type) ||
					byteOrder(a.name, b.name) ||
					(a.type === 'function' ? byteOrder(selector(a.order), selector(b.order)) : a.order - b.order),
			)
			.map((x) => x.item)
	}

	// ---- errors and events reached through internal calls ----
	const sourceOrder = (a, b) => byteOrder(a.file, b.file) || a.at - b.at

	const logs = memo((c) => {
		const own = []
		for (const k of linearize(c)) own.push(...k.members.filter((m) => m.d === 'error' || m.d === 'event'))
		const { sure, maybe } = followCalls ? reach(c) : { sure: new Set(), maybe: new Set() }
		for (const x of maybe) {
			if (!sure.has(x) && !own.includes(x)) reasons.add(`${c.name}: cannot decide whether ${qualified(x)} is reachable`)
		}
		const all = [...new Set([...own, ...maybe])]
		return {
			errors: all.filter((x) => x.d === 'error').sort(sourceOrder),
			events: all.filter((x) => x.d === 'event').sort(sourceOrder),
		}
	})

	const operators = []
	const globals = []
	for (const [path, file] of files) {
		const each = (list, ctx) => {
			for (const u of list) {
				for (const op of u.ops) operators.push(...lookupPath(op, ctx).filter((x) => x.d === 'function'))
				if (u.global) globals.push({ u, ctx })
			}
		}
		each(file.unit.usings, { file: path, contract: null })
	}

	const reach = (c) => {
		const chainOfBases = linearize(c)
		/** Most derived version of `f` as seen from `c`. */
		const dispatch = (f) => {
			if (!f.owner || !chainOfBases.includes(f.owner) || f.vis === 'private') return f
			for (const k of chainOfBases) {
				for (const m of k.members) {
					if (m.name === f.name && m.d === f.d && internalSignature(m) === internalSignature(f)) return m
				}
			}
			return f
		}
		/** @type {Map<any, Array<{ to: any[], sure: boolean }>>} */
		const edges = new Map()
		const work = []
		const visit = (node, body, ctx, locals, sure = true) => {
			if (edges.has(node)) return
			const list = []
			edges.set(node, list)
			for (const ref of body.refs) {
				const hit = resolveRef(ref, ctx, locals, c, dispatch)
				if (hit) list.push(sure ? hit : { ...hit, sure: false })
			}
			if (operators.length > 0) list.push({ to: operators, sure: false })
			for (const { to } of list) work.push(...to)
		}
		const localsOf = (f) => {
			const locals = Object.create(null)
			const ctx = ctxOf(f)
			for (const name in f.body.locals) {
				const t = f.body.locals[name]
				locals[name] = t && { t, ctx }
			}
			for (const q of [...f.params, ...f.returns]) if (q.name) locals[q.name] = { t: q.type, ctx }
			return locals
		}
		const roots = []
		const root = (x) => {
			roots.push(x)
			work.push(x)
		}
		for (const k of chainOfBases) {
			for (const b of k.bases) {
				const ctor = k.members.find((m) => m.d === 'constructor')
				visit(b, b.args, ctxOf(k), ctor ? localsOf(ctor) : table({}))
				roots.push(b)
			}
			for (const m of k.members) {
				if (m.d === 'constructor') root(m)
				else if (m.d === 'var' && m.init) {
					visit(m, m.init, ctxOf(k), table({}), !m.constant)
					roots.push(m)
				}
			}
		}
		for (const m of interfaceOf(c).values()) if (m.d === 'function') root(m)
		for (const d of ['fallback', 'receive']) {
			const f = special(c, d)
			if (f) root(f)
		}
		while (work.length > 0) {
			const f = work.pop()
			if (f.body) visit(f, f.body, ctxOf(f), localsOf(f))
		}

		const maybe = new Set()
		for (const list of edges.values()) for (const { to } of list) for (const x of to) if (isLog(x)) maybe.add(x)
		if (maybe.size === 0) return { sure: maybe, maybe }
		// Least fixpoint of what is certainly reached: when only one of several targets is called, whatever they share.
		const certain = new Map([...edges.keys()].map((n) => [n, new Set()]))
		const from = (x) => (isLog(x) ? new Set([x]) : (certain.get(x) ?? new Set()))
		for (let changed = true; changed; ) {
			changed = false
			for (const [node, list] of edges) {
				const mine = certain.get(node)
				const before = mine.size
				for (const { to, sure } of list) {
					if (!sure) continue
					const [first, ...rest] = to.map(from)
					for (const x of first) if (rest.every((s) => s.has(x))) mine.add(x)
				}
				if (mine.size !== before) changed = true
			}
		}
		const sure = new Set()
		for (const r of roots) for (const x of certain.get(r) ?? []) sure.add(x)
		return { sure, maybe }
	}
	const isLog = (x) => x.d === 'error' || x.d === 'event'

	/** Functions attached by `using` that could serve `receiver.name`. */
	const attached = (name, receiver, args, ctx) => {
		const out = new Set()
		const from = (u, uctx) => {
			if (receiver && u.target && !sameType(resolveType(u.target, uctx), receiver)) return
			const list = u.lib
				? (lookupPath(u.lib, uctx)[0]?.members ?? []).filter((m) => m.name === name)
				: u.fns.filter((f) => f[f.length - 1] === name).flatMap((f) => lookupPath(f, uctx))
			for (const f of list) {
				if (f.d !== 'function' || f.params.length === 0) continue
				if (args >= 0 && f.params.length !== args + 1) continue
				if (receiver && !convertible(receiver, paramsOf(f)[0].type)) continue
				out.add(f)
			}
		}
		for (const u of ctx.contract?.usings ?? []) from(u, ctx)
		for (const u of files.get(ctx.file)?.unit.usings ?? []) from(u, { file: ctx.file, contract: null })
		for (const g of globals) from(g.u, g.ctx)
		return [...out]
	}
	const sameType = (a, b) => identity(a) === identity(b)
	const convertible = (a, b) => {
		if (sameType(a, b)) return true
		if (a.k === 'contract' && b.k === 'contract') return linearize(a.x).includes(b.x)
		const family = (t) => (t.k === 'el' ? /^[a-z]+/.exec(t.n)?.[0] : '')
		return a.k === 'el' && b.k === 'el' && family(a) === family(b) && a.n !== 'bytes' && b.n !== 'bytes'
	}

	const isNative = (t, name) => {
		if (t.k === 'arr' || t.n === 'bytes') return /^(?:push|pop|length)$/.test(name)
		if (t.k === 'el') return /^(?:call|delegatecall|staticcall|transfer|send|balance|code|codehash)$/.test(name)
		return t.k === 'fn' && /^(?:selector|address)$/.test(name)
	}

	/** What an expression denotes: `{ t }` a value, `{ x }` declarations, `{ sup }` super, or null when unknown. */
	const infer = (e, ctx, locals, root) => {
		if (!e) return null
		if (e.e === 'id') {
			const n = e.n
			if (n in locals) return locals[n] && { t: resolveType(locals[n].t, locals[n].ctx) }
			if (n === 'this' && ctx.contract) return { t: { k: 'contract', x: ctx.contract } }
			if (n === 'super') return { sup: true }
			if (isElementary(n)) return { cast: el(n === 'uint' ? 'uint256' : n === 'int' ? 'int256' : n) }
			if (n === 'payable') return { cast: el('address payable') }
			const x = lookup(n, ctx)
			if (x.length > 0) return x[0].d === 'var' ? { t: varType(x[0]) } : { x }
			return { builtin: n }
		}
		if (e.e === 'idx') {
			const t = infer(e.of, ctx, locals, root)?.t
			return t?.k === 'map' ? { t: t.val } : t?.k === 'arr' ? { t: t.base } : null
		}
		if (e.e === 'mem') {
			const of = infer(e.of, ctx, locals, root)
			if (!of) return null
			if (of.builtin) {
				const known = BUILTIN_MEMBERS[`${of.builtin}.${e.n}`]
				return known ? { t: el(known) } : { builtin: `${of.builtin}.${e.n}` }
			}
			if (of.sup) return { sup: true, name: e.n }
			if (of.x) {
				const head = of.x[0]
				if (head.d === 'enum') return { t: { k: 'enum', x: head } }
				if (head.d === 'udvt') return { cast: e.n === 'wrap' ? { k: 'udvt', x: head } : underlying(head) }
				const x = memberOf(head, e.n)
				if (x.length === 0) return null
				return x[0].d === 'var' ? { t: varType(x[0]) } : { x }
			}
			if (of.t) {
				if (of.t.k === 'struct') {
					const m = membersOf(of.t.x).find((q) => q.name === e.n)
					if (m) return { t: m.type }
				}
				if (e.n === 'length') return { t: el('uint256') }
				return { on: of.t, name: e.n }
			}
			return null
		}
		const f = infer(e.f, ctx, locals, root)
		if (!f) return null
		if (f.cast) return { t: f.cast }
		if (f.builtin) {
			const known = BUILTIN_CALLS[f.builtin] ?? (f.builtin.startsWith('abi.encode') ? 'bytes' : undefined)
			return known ? { t: el(known) } : null
		}
		if (f.x?.[0].d === 'contract' || f.x?.[0].d === 'struct' || f.x?.[0].d === 'enum') {
			return { t: { k: f.x[0].d, x: f.x[0] } }
		}
		let called = []
		if (f.x) called = f.x.filter((x) => x.d === 'function' && x.params.length === e.args)
		else if (f.on) {
			if (f.on.k === 'contract') {
				called = inContract(f.on.x, f.name).filter((x) => x.d === 'function' && x.params.length === e.args)
			}
			called = [...called, ...attached(f.name, f.on, e.args, ctx)]
		}
		if (called.length === 0) return null
		const types = called.map((x) => (x.returns.length === 1 ? returnsOf(x)[0].type : null))
		return types[0] && types.every((t) => t && sameType(t, types[0])) ? { t: types[0] } : null
	}

	/** Internal calls, errors and events that one reference can lead to. */
	const resolveRef = (ref, ctx, locals, root, dispatch) => {
		const { x: e, args } = ref
		if (!e) return null
		const fits = (x) => args < 0 || x.params.length === args
		const internal = (x) =>
			!(x.owner?.kind === 'library' && (x.vis === 'external' || x.vis === 'public') && x.owner !== root)
		const group = (list, sure = true) => {
			const to = [...new Set(list)]
			return to.length > 0 ? { to, sure } : null
		}
		if (e.e === 'id' && e.n in locals && args < 0) return null
		const denoted =
			e.e === 'id' && e.n in locals ? { x: lookup(e.n, ctx), shadowed: true } : infer(e, ctx, locals, root)
		if (e.e === 'mem' && !denoted) {
			// Receiver of unknown type: any attached function of that name may be meant, or a built-in member.
			return group(attached(e.n, null, args, ctx).filter(internal), false)
		}
		if (!denoted) return null
		if (denoted.sup) {
			if (!denoted.name || !ctx.contract) return null
			const order = linearize(root)
			const after = order.slice(order.indexOf(ctx.contract) + 1)
			const found = new Map()
			for (const k of after) {
				for (const m of k.members) {
					if (m.d !== 'function' || m.name !== denoted.name || !fits(m) || !m.implemented) continue
					if (!found.has(internalSignature(m))) found.set(internalSignature(m), m)
				}
			}
			return group(found.values())
		}
		if (denoted.on) {
			const t = denoted.on
			const list = attached(denoted.name, t, args, ctx).filter(internal)
			const native =
				isNative(t, denoted.name) ||
				(t.k === 'contract' && inContract(t.x, denoted.name).some((x) => x.d === 'var' || (x.params && fits(x))))
			return group(list, !native)
		}
		if (!denoted.x) return null
		if (denoted.x.every(isLog)) return args < 0 ? null : group(denoted.x.filter(fits))
		const functions = denoted.x.filter((x) => (x.d === 'function' || x.d === 'modifier') && fits(x) && internal(x))
		// `Base.f()` names one implementation; an unqualified `f()` is virtual.
		const isStatic = e.e === 'mem'
		const targets = new Map()
		for (const f of functions) {
			// A member of an unrelated contract is only named for its selector.
			if (isStatic && f.owner && f.owner.kind !== 'library' && !linearize(root).includes(f.owner)) continue
			const key = f.owner && f.owner.kind !== 'library' ? internalSignature(f) : f
			if (!targets.has(key)) targets.set(key, isStatic ? f : dispatch(f))
		}
		return group(targets.values(), !denoted.shadowed)
	}

	// ---- NatSpec ----
	const tagsOf = memo((x) => parseDoc(x.doc))
	const basesOf = (x) => {
		const out = new Set()
		const searched = new Set()
		const search = (c) => {
			if (searched.has(c)) return
			searched.add(c)
			const same = c.members.find(
				(m) =>
					m !== x &&
					m.name === x.name &&
					(m.d === 'function' || m.d === 'var') &&
					(m.d === 'function' && x.d === 'function'
						? internalSignature(m) === internalSignature(x)
						: signature(m) === signature(x)),
			)
			if (same) out.add(same)
			else for (const b of directBases(c)) search(b)
		}
		if (x.owner && x.vis !== 'private') for (const b of directBases(x.owner)) search(b)
		return [...out]
	}
	const directBases = memo((c) =>
		c.bases.map((b) => lookupPath(b.path, { file: c.file, contract: null })[0]).filter((b) => b?.d === 'contract'),
	)
	const noticeOf = memo((x) => {
		const tags = tagsOf(x)
		if (x.d !== 'function' && x.d !== 'var') return tags.notice
		if (tags.inheritdoc) {
			const target = lookupPath(tags.inheritdoc.trim().split('.'), ctxOf(x))[0]
			if (tags.notice !== undefined || target?.d !== 'contract') return tags.notice
			for (const k of linearize(target)) {
				const same = k.members.find((m) => m.name === x.name && m.doc !== undefined && signature(m) === signature(x))
				if (same) return noticeOf(same)
			}
			return undefined
		}
		if (tags.any) return tags.notice
		const bases = basesOf(x)
		if (bases.length !== 1) return undefined
		const names = (f) => (f.params ?? []).map((q) => q.name).join()
		return x.d === 'var' || names(x) === names(bases[0]) ? noticeOf(bases[0]) : undefined
	})

	const userdoc = (c) => {
		const events = {}
		const errors = {}
		const methods = {}
		const used = logs(c)
		for (const x of used.events) if (noticeOf(x)) events[signature(x)] = { notice: noticeOf(x) }
		for (const x of used.errors) {
			if (noticeOf(x)) (errors[signature(x)] ??= []).push({ notice: noticeOf(x) })
		}
		const ctor = c.members.find((m) => m.d === 'constructor')
		if (ctor && noticeOf(ctor)) methods.constructor = { notice: noticeOf(ctor) }
		for (const [sig, m] of interfaceOf(c)) if (noticeOf(m)) methods[sig] = { notice: noticeOf(m) }
		const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => byteOrder(a, b)))
		const out = {}
		if (Object.keys(errors).length > 0) out.errors = sorted(errors)
		if (Object.keys(events).length > 0) out.events = sorted(events)
		out.kind = 'user'
		out.methods = sorted(methods)
		if (noticeOf(c)) out.notice = noticeOf(c)
		out.version = 1
		return out
	}

	return { abi, userdoc }
}

/** @returns {{ notice?: string, inheritdoc?: string, any: boolean }} */
const parseDoc = (doc) => {
	const tags = table({ any: false })
	if (doc === undefined) return tags
	let tag = ''
	// Quirk of `solc`: a tag that ends its line takes the next line as content, even if that starts with a tag.
	let open = false
	for (const line of doc.split('\n')) {
		if (open) {
			tags[tag] += line.trimStart()
			open = false
			continue
		}
		const m = /^\s*@([\w:-]+)(?:[ \t]+(.*))?$/.exec(line)
		if (m) {
			tag = m[1]
			tags.any = true
			open = m[2] === undefined
			tags[tag] = (tags[tag] ?? '') + (m[2] ?? '')
		} else if (tag) {
			if (line === '') continue
			tags[tag] += (/^\s/.test(line) ? '' : ' ') + line
		} else if (line.trim()) {
			tag = 'notice'
			tags.any = true
			tags.notice = line.trimStart()
		}
	}
	return tags
}
