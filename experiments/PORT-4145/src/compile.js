import {
	buildHelpers,
	call,
	EXPORTED,
	F,
	fail,
	G,
	GLOBAL_TYPES,
	g,
	get,
	gset,
	HELPER_COUNT,
	HOST,
	IMPORTS,
	LOG,
	n32,
	n64,
	set,
} from './helpers.js'
import {
	CALLDATA,
	CODE,
	CONTEXT,
	CTX,
	JUMPS,
	MAX_CODE,
	MEMORY,
	PAGES,
	SCRATCH,
	STACK,
	STATUS,
	TOPICS,
	ZERO,
} from './layout.js'
import { encodeModule, Fn, I32, I64, V128 } from './wasm.js'

const M64 = 0xffffffffffffffffn
const M256 = (1n << 256n) - 1n
/** Bias that keeps static stack offsets positive (32 bytes per slot). */
const BIAS = 1024
/** EVM instructions a trace may follow through static jumps before it is cut. */
const TRACE_BUDGET = 160

const GAS = new Uint16Array(256)
const setGas = (cost, ...ops) => {
	for (const op of ops) GAS[op] = cost
}
setGas(2, 0x30, 0x32, 0x33, 0x34, 0x36, 0x38, 0x3a, 0x3d, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x48, 0x4a, 0x50)
setGas(2, 0x58, 0x59, 0x5a, 0x5f)
setGas(3, 0x01, 0x03, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d)
setGas(3, 0x35, 0x37, 0x39, 0x3e, 0x51, 0x52, 0x53, 0x5e)
setGas(5, 0x02, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x1e, 0x47)
setGas(8, 0x08, 0x09, 0x56)
setGas(10, 0x0a, 0x57)
setGas(1, 0x5b)
setGas(30, 0x20)
setGas(100, 0x5c, 0x5d)
for (let op = 0x60; op <= 0x9f; op++) GAS[op] = 3
for (let n = 0; n <= 4; n++) GAS[0xa0 + n] = 375 * (n + 1)

const TERMINATORS = new Set([0x00, 0xf3, 0xfd, 0xfe])
const HALT_INVALID = 2

const constant = (word) => {
	let v = 0n
	for (let i = 3; i >= 0; i--) {
		const l = word.limbs[i]
		if (l?.[0] !== 'i64') return undefined
		v = (v << 64n) | l[1]
	}
	return v
}
const isConst = (e, v) => e[0] === 'i64' && (v === undefined || e[1] === v)
const word = (v) => ({ limbs: [0n, 64n, 128n, 192n].map((s) => ['i64', (v >> s) & M64]) })
const signed = (v) => BigInt.asIntN(256, v)

/** Constant folding for two-operand instructions. */
const FOLD = {
	1: (a, b) => a + b,
	2: (a, b) => a * b,
	3: (a, b) => a - b,
	4: (a, b) => (b ? a / b : 0n),
	6: (a, b) => (b ? a % b : 0n),
	16: (a, b) => (a < b ? 1n : 0n),
	17: (a, b) => (a > b ? 1n : 0n),
	18: (a, b) => (signed(a) < signed(b) ? 1n : 0n),
	19: (a, b) => (signed(a) > signed(b) ? 1n : 0n),
	20: (a, b) => (a === b ? 1n : 0n),
	22: (a, b) => a & b,
	23: (a, b) => a | b,
	24: (a, b) => a ^ b,
	27: (a, b) => (a < 256n ? b << a : 0n),
	28: (a, b) => (a < 256n ? b >> a : 0n),
}

class Trace {
	constructor(program, start) {
		this.program = program
		this.start = start
		this.fn = new Fn([], [I32])
		this.spLocal = this.fn.local(I32)
		this.out = []
		this.stack = []
		this.need = 0
		this.high = 0
		this.nested = 0
		this.segment()
	}

	/** Starts a new static gas segment; its total is known once the trace is done. */
	segment() {
		this.cost = { gas: 0 }
		this.out.push(['charge', this.cost])
	}

	def(e, type = I64) {
		if (e[0] === 'get' || e[0] === 'i64') return e
		const local = this.fn.local(type)
		this.out.push(set(local, e))
		return get(local)
	}

	/** Defines several locals from one multi-value call. */
	defs(e, n = 4) {
		const locals = Array.from({ length: n }, () => this.fn.local())
		this.out.push(['set', locals, e])
		return { limbs: locals.map(get) }
	}

	slotAddress(position) {
		return (position + BIAS) * 32
	}

	limb(w, i) {
		const known = w.limbs[i]
		if (known) return known
		const e = this.def(['i64.load', this.slotAddress(w.slot) + i * 8, get(this.spLocal)])
		// A load made inside a side exit does not dominate the rest of the trace.
		if (!this.nested) w.limbs[i] = e
		return e
	}

	all(w) {
		return [0, 1, 2, 3].map((i) => this.limb(w, i))
	}

	pop() {
		if (this.stack.length) return this.stack.pop()
		this.need++
		return { limbs: [], slot: -this.need }
	}

	push(w) {
		this.stack.push(w)
		this.high = Math.max(this.high, this.stack.length - this.need)
	}

	/** Makes entry-stack slots down to depth `n` explicit so DUP and SWAP can index them. */
	reach(n) {
		while (this.stack.length < n) {
			this.need++
			this.stack.unshift({ limbs: [], slot: -this.need })
		}
	}

	bool(e) {
		return { limbs: [this.def(['i64.extend_u', e]), ...[0, 0, 0].map(n64)] }
	}

	or(limbs) {
		const live = limbs.filter((l) => !isConst(l, 0n))
		return live.length ? live.reduce((a, b) => ['i64.or', a, b]) : n64(0)
	}

	bit(op, a, b) {
		if (op === 'and') {
			if (isConst(a, 0n) || isConst(b, 0n)) return n64(0)
			if (isConst(a, M64)) return b
			if (isConst(b, M64)) return a
		} else {
			if (isConst(a, 0n)) return b
			if (isConst(b, 0n)) return a
		}
		return this.def([`i64.${op}`, a, b])
	}

	add(x, y) {
		const a = this.all(x)
		const b = this.all(y)
		const limbs = []
		let carry = n64(0)
		for (let i = 0; i < 4; i++) {
			const partial = isConst(b[i], 0n) ? a[i] : this.def(['i64.add', a[i], b[i]])
			const c1 = isConst(b[i], 0n) ? undefined : ['i64.lt_u', partial, b[i]]
			const sum = isConst(carry, 0n) ? partial : this.def(['i64.add', partial, carry])
			const c2 = isConst(carry, 0n) ? undefined : ['i64.lt_u', sum, carry]
			limbs.push(sum)
			if (i === 3) break
			if (!c1 && !c2) carry = n64(0)
			else carry = this.def(['i64.extend_u', c1 && c2 ? ['i32.or', c1, c2] : (c1 ?? c2)])
		}
		return { limbs }
	}

	sub(x, y) {
		const a = this.all(x)
		const b = this.all(y)
		const limbs = []
		let borrow = n64(0)
		for (let i = 0; i < 4; i++) {
			const partial = isConst(b[i], 0n) ? a[i] : this.def(['i64.sub', a[i], b[i]])
			const b1 = isConst(b[i], 0n) ? undefined : ['i64.lt_u', a[i], b[i]]
			const difference = isConst(borrow, 0n) ? partial : this.def(['i64.sub', partial, borrow])
			const b2 = isConst(borrow, 0n) ? undefined : ['i64.lt_u', partial, borrow]
			limbs.push(difference)
			if (i === 3) break
			if (!b1 && !b2) borrow = n64(0)
			else borrow = this.def(['i64.extend_u', b1 && b2 ? ['i32.or', b1, b2] : (b1 ?? b2)])
		}
		return { limbs }
	}

	/** a < b as an i32 expression, comparing from the least significant limb up. */
	less(x, y, isSigned) {
		const a = this.all(x)
		const b = this.all(y)
		let result
		for (let i = 0; i < 4; i++) {
			if (i > 0 && isConst(a[i], 0n) && isConst(b[i], 0n)) continue
			const lt = [i === 3 && isSigned ? 'i64.lt_s' : 'i64.lt_u', a[i], b[i]]
			result = result ? ['select', lt, result, ['i64.ne', a[i], b[i]]] : lt
		}
		return result
	}

	equal(x, y) {
		const a = this.all(x)
		const b = this.all(y)
		const differences = a.flatMap((l, i) =>
			isConst(l) && isConst(b[i]) && l[1] === b[i][1]
				? []
				: [isConst(l, 0n) ? b[i] : isConst(b[i], 0n) ? l : ['i64.xor', l, b[i]]],
		)
		return ['i64.eqz', differences.length ? differences.reduce((p, q) => ['i64.or', p, q]) : n64(0)]
	}

	shiftConst(w, by, left) {
		if (by >= 256n) return word(0n)
		const a = this.all(w)
		const limb = Number(by >> 6n)
		const bits = by & 63n
		const at = (i) => a[i] ?? n64(0)
		const shift = (op, e, n) => (isConst(e, 0n) ? e : this.def([op, e, n64(n)]))
		const limbs = [0, 1, 2, 3].map((i) => {
			const main = at(left ? i - limb : i + limb)
			if (bits === 0n) return main
			const other = at(left ? i - limb - 1 : i + limb + 1)
			return this.bit(
				'or',
				shift(left ? 'i64.shl' : 'i64.shr_u', main, bits),
				shift(left ? 'i64.shr_u' : 'i64.shl', other, 64n - bits),
			)
		})
		return { limbs }
	}

	/** Sign-extends from bit `bits` - 1. */
	extend(w, bits) {
		if (bits >= 256) return w
		const a = this.all(w)
		const top = (bits - 1) >> 6
		const spare = BigInt(63 - ((bits - 1) & 63))
		const head = spare ? this.def(['i64.shr_s', ['i64.shl', a[top], n64(spare)], n64(spare)]) : a[top]
		const fill = this.def(['i64.shr_s', head, n64(63)])
		return { limbs: a.map((l, i) => (i < top ? l : i === top ? head : fill)) }
	}

	loadBE(address) {
		const vector = (offset) => this.def(['reverse', ['v128.load', offset, address]], V128)
		const high = vector(0)
		const low = vector(16)
		return { limbs: [low, low, high, high].map((v, i) => this.def(['lane', i & 1, v])) }
	}

	storeBE(address, w) {
		const l = this.all(w)
		this.out.push(
			['v128.store', 0, address, ['reverse', ['pair', l[2], l[3]]]],
			['v128.store', 16, address, ['reverse', ['pair', l[0], l[1]]]],
		)
	}

	/** Native address of `size` bytes of EVM memory at a stack-supplied offset. */
	memory(w, size) {
		const l = this.all(w)
		const c = constant(w)
		if (c !== undefined && c >= 1n << 25n) {
			this.out.push(fail(STATUS.HALT, 1))
			return n32(MEMORY)
		}
		if (c === undefined) {
			const high = this.or([l[1], l[2], l[3]])
			const tooFar = ['i64.shr_u', l[0], n64(25)]
			this.out.push([
				'if',
				['i64.ne', isConst(high) ? tooFar : ['i64.or', high, tooFar], n64(0)],
				[fail(STATUS.HALT, 1)],
			])
		}
		const end = this.def(c === undefined ? ['i64.add', l[0], n64(size)] : n64(c + BigInt(size)))
		this.out.push(['if', ['i64.gt_u', end, ['i64.extend_u', g('msize')]], [call('expand', end)]])
		if (c !== undefined) return n32(MEMORY + Number(c))
		return this.def(['i32.add', ['i32.wrap', l[0]], n32(MEMORY)], I32)
	}

	range(offset, size) {
		const o = this.all(offset)
		const s = this.all(size)
		const at = this.def(call('range', this.or(o.slice(1)), o[0], this.or(s.slice(1)), s[0]), I32)
		return [at, this.def(['i32.wrap', s[0]], I32)]
	}

	host(op, words) {
		words.forEach((w, k) => {
			this.out.push(...this.all(w).map((l, i) => ['i64.store', SCRATCH + k * 32 + i * 8, n32(0), l]))
		})
		this.out.push(['call', HOST, n32(op)])
		return { limbs: [0, 1, 2, 3].map((i) => this.def(['i64.load', SCRATCH + 96 + i * 8, n32(0)])) }
	}

	shiftVariable(op, by, w) {
		const s = this.all(by)
		const value = this.all(w)
		const inRange = this.def(
			['i64.extend_u', ['i64.eqz', ['i64.or', this.or(s.slice(1)), ['i64.shr_u', s[0], n64(8)]]]],
			I64,
		)
		const mask = this.def(['i64.sub', n64(0), inRange])
		const shifted = this.defs(call(op, ...value, ['i64.and', s[0], n64(255)]))
		return { limbs: shifted.limbs.map((l) => this.def(['i64.and', l, mask])) }
	}

	/** Writes the virtual stack back to memory and continues at `target`. */
	exit(target) {
		const base = -this.need
		const stores = []
		this.stack.forEach((w, i) => {
			const position = base + i
			if (w.slot === position) return
			const c = constant(w)
			if (c !== undefined) this.program.reference(c)
			stores.push(...this.all(w).map((l, k) => ['i64.store', this.slotAddress(position) + k * 8, get(this.spLocal), l]))
		})
		// Loads above, stores below: values that change position cannot clobber each other.
		this.out.push(...stores)
		const height = base + this.stack.length
		const sp = height ? ['i32.add', get(this.spLocal), n32(height * 32)] : get(this.spLocal)
		if (target.pc === this.start) {
			this.out.push(set(this.spLocal, sp), ['br', this.nested])
			this.loops = true
			return
		}
		this.out.push(gset('sp', ['i32.add', sp, n32(BIAS * 32)]))
		this.out.push(['return', target.index ?? n32(this.program.trace(target.pc))])
	}

	/** Emits a side exit guarded by an i32 condition. */
	exitIf(condition, target) {
		const outer = this.out
		this.out = []
		this.nested++
		this.exit(target)
		this.nested--
		const body = this.out
		this.out = outer
		this.out.push(['if', condition, body])
	}

	dynamicTarget(w) {
		const l = this.all(w)
		const { code } = this.program
		this.out.push(['if', ['i64.ge_u', l[0], n64(code.length)], [fail(STATUS.HALT, HALT_INVALID)]])
		const high = this.or(l.slice(1))
		if (!isConst(high, 0n)) this.out.push(['if', ['i64.ne', high, n64(0)], [fail(STATUS.HALT, HALT_INVALID)]])
		const entry = this.def(['i32.load16_u', JUMPS, ['i32.shl', ['i32.wrap', l[0]], n32(1)]], I32)
		this.out.push(
			['if', ['i32.eqz', entry], [fail(STATUS.HALT, HALT_INVALID)]],
			['if', ['i32.eq', entry, n32(0xffff)], [fail(STATUS.UNTRANSLATED)]],
		)
		return { index: ['i32.sub', entry, n32(1)] }
	}

	compile() {
		const { code, jumpdests } = this.program
		let pc = this.start
		let steps = 0
		const visits = new Map()
		const binary = (op) => {
			const a = this.pop()
			const b = this.pop()
			const ca = constant(a)
			const cb = constant(b)
			if (ca !== undefined && cb !== undefined && FOLD[op]) return word(FOLD[op](ca, cb) & M256)
			switch (op) {
				case 0x01:
					return ca !== undefined ? this.add(b, a) : this.add(a, b)
				case 0x02:
					return this.defs(call('mul', ...this.all(a), ...this.all(b)))
				case 0x03:
					return this.sub(a, b)
				case 0x04:
				case 0x06:
					return this.defs(call(op === 4 ? 'udiv' : 'umod', ...this.all(a), ...this.all(b)))
				case 0x0a:
					this.out.push(call('expGas', ...this.all(b)))
					return this.host(op, [a, b])
				case 0x0b:
					return ca === undefined ? this.host(op, [a, b]) : ca >= 31n ? b : this.extend(b, Number(ca) * 8 + 8)
				case 0x10:
					return this.bool(this.less(a, b))
				case 0x11:
					return this.bool(this.less(b, a))
				case 0x12:
					return this.bool(this.less(a, b, true))
				case 0x13:
					return this.bool(this.less(b, a, true))
				case 0x14:
					return this.bool(this.equal(a, b))
				case 0x16:
				case 0x17:
				case 0x18: {
					const name = { 22: 'and', 23: 'or', 24: 'xor' }[op]
					const x = this.all(a)
					const y = this.all(b)
					return { limbs: x.map((l, i) => this.bit(name, l, y[i])) }
				}
				case 0x1b:
				case 0x1c:
					return ca === undefined
						? this.shiftVariable(op === 0x1b ? 'shl' : 'shr', a, b)
						: this.shiftConst(b, ca, op === 0x1b)
				default:
					return this.host(op, [a, b])
			}
		}

		for (;;) {
			if (pc >= code.length) {
				this.out.push(['return', n32(-1)])
				break
			}
			if (steps++ > TRACE_BUDGET) {
				this.exit({ pc })
				break
			}
			const op = code[pc]
			this.cost.gas += GAS[op]
			if (op === 0x5f || (op >= 0x60 && op <= 0x7f)) {
				let v = 0n
				const size = op - 0x5f
				for (let i = 1; i <= size; i++) v = (v << 8n) | BigInt(code[pc + i] ?? 0)
				this.push(word(v))
				pc += size + 1
				continue
			}
			if (op >= 0x80 && op <= 0x8f) {
				const n = op - 0x7f
				this.reach(n)
				this.push(this.stack[this.stack.length - n])
				pc++
				continue
			}
			if (op >= 0x90 && op <= 0x9f) {
				const n = op - 0x8f
				this.reach(n + 1)
				const top = this.stack.length - 1
				const other = top - n
				const held = this.stack[top]
				this.stack[top] = this.stack[other]
				this.stack[other] = held
				pc++
				continue
			}
			if (op === 0x56) {
				const target = this.pop()
				const c = constant(target)
				if (c === undefined) {
					this.exit(this.dynamicTarget(target))
					break
				}
				if (!jumpdests.has(Number(c))) {
					this.out.push(fail(STATUS.HALT, HALT_INVALID))
					break
				}
				pc = Number(c)
				const seen = (visits.get(pc) ?? 0) + 1
				visits.set(pc, seen)
				if (pc === this.start || seen > 3) {
					this.exit({ pc })
					break
				}
				continue
			}
			if (op === 0x57) {
				const target = this.pop()
				const condition = this.pop()
				const c = constant(target)
				const known = constant(condition)
				if (known === 0n) {
					pc++
					continue
				}
				const test = this.or(this.all(condition))
				if (c === undefined) {
					const outer = this.out
					this.out = []
					this.nested++
					this.exit(this.dynamicTarget(target))
					this.nested--
					const body = this.out
					this.out = outer
					this.out.push(['if', ['i64.ne', test, n64(0)], body])
				} else if (!jumpdests.has(Number(c))) {
					this.out.push(['if', ['i64.ne', test, n64(0)], [fail(STATUS.HALT, HALT_INVALID)]])
				} else if (known !== undefined || (this.program.isCold(pc + 1) && Number(c) !== this.start)) {
					// The fall-through only reverts (a require): keep going down the taken side.
					if (known === undefined) this.exitIf(['i64.eqz', test], { pc: pc + 1 })
					this.segment()
					pc = Number(c)
					const seen = (visits.get(pc) ?? 0) + 1
					visits.set(pc, seen)
					if (pc === this.start || seen > 3) {
						this.exit({ pc })
						break
					}
					continue
				} else this.exitIf(['i64.ne', test, n64(0)], { pc: Number(c) })
				this.segment()
				pc++
				continue
			}
			if (TERMINATORS.has(op)) {
				if (op === 0xfe) this.out.push(fail(STATUS.HALT, HALT_INVALID))
				else if (op === 0) this.out.push(['return', n32(-1)])
				else {
					const offset = this.pop()
					const [at, size] = this.range(offset, this.pop())
					this.out.push(gset('retPtr', ['i32.add', at, n32(MEMORY)]), gset('retLen', size))
					this.out.push(['return', n32(op === 0xf3 ? -1 : -2)])
				}
				break
			}
			if (CONTEXT[op] !== undefined) {
				const base = CTX + CONTEXT[op] * 32
				this.push({ limbs: [0, 1, 2, 3].map((i) => this.def(['i64.load', base + i * 8, n32(0)])) })
			} else if (
				(op >= 0x01 && op <= 0x07) ||
				op === 0x0a ||
				op === 0x0b ||
				(op >= 0x10 && op <= 0x14) ||
				(op >= 0x16 && op <= 0x18) ||
				(op >= 0x1a && op <= 0x1d)
			) {
				this.push(binary(op))
			} else if (op >= 0xa0 && op <= 0xa4) {
				const offset = this.pop()
				const [at, size] = this.range(offset, this.pop())
				const n = op - 0xa0
				for (let k = 0; k < n; k++) this.storeBE(n32(TOPICS + k * 32), this.pop())
				this.out.push(call('charge', ['i64.shl', ['i64.extend_u', size], n64(3)]))
				this.out.push(['call', LOG, ['i32.add', at, n32(MEMORY)], size, n32(n)])
			} else {
				switch (op) {
					case 0x08:
					case 0x09: {
						const [a, b, m] = [this.pop(), this.pop(), this.pop()]
						this.push(this.host(op, [a, b, m]))
						break
					}
					case 0x15: {
						const e = this.or(this.all(this.pop()))
						this.push(isConst(e) ? word(e[1] === 0n ? 1n : 0n) : this.bool(['i64.eqz', e]))
						break
					}
					case 0x19:
						this.push({
							limbs: this.all(this.pop()).map((l) =>
								isConst(l) ? n64(l[1] ^ M64) : this.def(['i64.xor', l, n64(M64)]),
							),
						})
						break
					case 0x1e:
						this.push(this.host(op, [this.pop()]))
						break
					case 0x20: {
						const offset = this.pop()
						const [at, size] = this.range(offset, this.pop())
						this.push(this.defs(call('sha3', at, size)))
						break
					}
					case 0x35: {
						const l = this.all(this.pop())
						const high = this.or(l.slice(1))
						const inside = ['i64.lt_u', l[0], ['i64.extend_u', g('cdLen')]]
						const address = this.def(
							[
								'select',
								['i32.add', ['i32.wrap', l[0]], n32(CALLDATA)],
								n32(ZERO),
								isConst(high, 0n) ? inside : ['i32.and', inside, ['i64.eqz', high]],
							],
							I32,
						)
						this.push(this.loadBE(address))
						break
					}
					case 0x36:
						this.push({ limbs: [this.def(['i64.extend_u', g('cdLen')]), ...[0, 0, 0].map(n64)] })
						break
					case 0x37:
					case 0x39:
					case 0x5e: {
						const [to, from, size] = [this.pop(), this.pop(), this.pop()]
						const [at, n] = this.range(to, size)
						if (op === 0x5e) {
							const [source] = this.range(from, size)
							this.out.push(
								call('charge', ['i64.mul', ['i64.extend_u', ['i32.shr_u', ['i32.add', n, n32(31)], n32(5)]], n64(3)]),
								['memory.copy', ['i32.add', at, n32(MEMORY)], ['i32.add', source, n32(MEMORY)], n],
							)
							break
						}
						const f = this.all(from)
						this.out.push(
							call(
								'copy',
								at,
								n32(op === 0x37 ? CALLDATA : CODE),
								op === 0x37 ? g('cdLen') : n32(code.length),
								this.or(f.slice(1)),
								f[0],
								n,
							),
						)
						break
					}
					case 0x38:
						this.push(word(BigInt(code.length)))
						break
					case 0x3d:
						// No call can complete in this engine, so there is never return data.
						this.push(word(0n))
						break
					case 0x3e: {
						this.pop()
						const wanted = [...this.all(this.pop()), ...this.all(this.pop())]
						this.out.push(['if', ['i64.ne', this.or(wanted), n64(0)], [fail(STATUS.HALT, HALT_INVALID)]])
						break
					}
					case 0x50:
						this.pop()
						break
					case 0x51:
						this.push(this.loadBE(this.memory(this.pop(), 32)))
						break
					case 0x52: {
						const address = this.memory(this.pop(), 32)
						const value = this.pop()
						const c = constant(value)
						if (c !== undefined) this.program.reference(c)
						this.storeBE(address, value)
						break
					}
					case 0x53: {
						const address = this.memory(this.pop(), 1)
						this.out.push(['i32.store8', 0, address, ['i32.wrap', this.limb(this.pop(), 0)]])
						break
					}
					case 0x54:
						this.push(this.defs(call('sload', ...this.all(this.pop()))))
						break
					case 0x55: {
						// The 2300 gas sentry must see exact gas, so later costs are charged later.
						const key = this.pop()
						this.out.push(call('sstore', ...this.all(key), ...this.all(this.pop())))
						this.segment()
						break
					}
					case 0x5c:
						this.push(this.defs(call('tload', ...this.all(this.pop()))))
						break
					case 0x5d: {
						const key = this.pop()
						this.out.push(call('tstore', ...this.all(key), ...this.all(this.pop())))
						break
					}
					case 0x58:
						this.push(word(BigInt(pc)))
						break
					case 0x59:
						this.push({ limbs: [this.def(['i64.extend_u', g('msize')]), ...[0, 0, 0].map(n64)] })
						break
					case 0x5a:
						this.push({ limbs: [this.def(g('gas')), ...[0, 0, 0].map(n64)] })
						this.segment()
						break
					case 0x5b:
						break
					default:
						// Calls, creates and account queries: refuse loudly, never guess.
						this.program.unsupported.add(op)
						this.out.push(fail(KNOWN_UNSUPPORTED.has(op) ? STATUS.UNSUPPORTED : STATUS.HALT, op))
						this.finish()
						return this.fn
				}
			}
			pc++
		}
		this.finish()
		return this.fn
	}

	finish() {
		const body = []
		// One bounds check per trace covers every push and pop inside it.
		const sp = get(this.spLocal)
		const low = n32(STACK - BIAS * 32 + this.need * 32)
		const span = 1024 * 32 - (this.need + Math.max(this.high, 0)) * 32
		body.push(['if', ['i32.gt_u', ['i32.sub', sp, low], n32(Math.max(span, 0))], [fail(STATUS.HALT, 3)]])
		for (const s of this.out) {
			if (s[0] !== 'charge') body.push(s)
			else if (s[1].gas)
				body.push(gset('gas', ['i64.sub', g('gas'), n64(s[1].gas)]), [
					'if',
					['i64.lt_s', g('gas'), n64(0)],
					[fail(STATUS.HALT, 1)],
				])
		}
		this.fn.push(set(this.spLocal, ['i32.sub', g('sp'), n32(BIAS * 32)]))
		if (this.loops) this.fn.push(['loop', body], ['unreachable'])
		else this.fn.push(...body, ['unreachable'])
	}
}

/** Real EVM instructions this slice does not implement. */
const KNOWN_UNSUPPORTED = new Set([0x31, 0x3b, 0x3c, 0x3f, 0x40, 0x49, 0xf0, 0xf1, 0xf2, 0xf4, 0xf5, 0xfa, 0xff])

class Program {
	constructor(code) {
		this.code = code
		this.jumpdests = new Set()
		this.unsupported = new Set()
		this.traces = new Map()
		this.queue = []
		this.cold = new Map()
		for (let pc = 0; pc < code.length; pc++) {
			const op = code[pc]
			if (op === 0x5b) this.jumpdests.add(pc)
			else if (op >= 0x60 && op <= 0x7f) pc += op - 0x5f
		}
	}

	trace(pc) {
		let index = this.traces.get(pc)
		if (index === undefined) {
			index = this.traces.size
			this.traces.set(pc, index)
			this.queue.push(pc)
		}
		return index
	}

	/** A constant that escapes to memory may later be used as a jump target. */
	reference(value) {
		if (value < 0x10000n && this.jumpdests.has(Number(value))) this.trace(Number(value))
	}

	/** Whether straight-line execution from `pc` can only revert. */
	isCold(pc, hops = 0) {
		const known = this.cold.get(pc)
		if (known !== undefined) return known
		this.cold.set(pc, false)
		const { code } = this
		let pushed
		let result = false
		for (let at = pc; at < code.length; at++) {
			const op = code[at]
			if (op === 0xfd || op === 0xfe) {
				result = true
				break
			}
			if (op === 0x56) {
				result = pushed !== undefined && hops < 6 && this.jumpdests.has(pushed) && this.isCold(pushed, hops + 1)
				break
			}
			if (op === 0x57 || op === 0x00 || op === 0xf3) break
			pushed = undefined
			if (op >= 0x60 && op <= 0x7f) {
				const size = op - 0x5f
				pushed = 0
				for (let i = 1; i <= size; i++) pushed = pushed * 256 + (code[at + i] ?? 0)
				at += size
			}
		}
		this.cold.set(pc, result)
		return result
	}
}

/**
 * Compiles EVM bytecode to a self-contained WebAssembly module.
 *
 * @param {Uint8Array} code
 * @returns {{ wasm: Uint8Array, traces: number, unsupported: number[] }}
 */
export const compileEvm = (code) => {
	if (code.length > MAX_CODE) throw new Error(`bytecode is ${code.length} bytes; the limit is ${MAX_CODE}`)
	const program = new Program(code)
	program.trace(0)
	const fns = buildHelpers()
	while (program.queue.length) fns.push(new Trace(program, program.queue.shift()).compile())

	const first = IMPORTS.length + HELPER_COUNT
	const jumps = new Uint8Array(code.length * 2)
	const view = new DataView(jumps.buffer)
	for (const pc of program.jumpdests) {
		const index = program.traces.get(pc)
		view.setUint16(pc * 2, index === undefined ? 0xffff : index + 1, true)
	}
	const wasm = encodeModule({
		imports: IMPORTS,
		fns,
		globals: GLOBAL_TYPES,
		exports: [
			{ name: 'memory', kind: 2, index: 0 },
			...EXPORTED.map((name) => ({ name, kind: 0, index: F[name] })),
			...['gas', 'refund', 'status', 'detail', 'retPtr', 'retLen', 'used'].map((name) => ({
				name,
				kind: 3,
				index: G[name],
			})),
		],
		table: Array.from({ length: program.traces.size }, (_, i) => first + i),
		pages: PAGES,
		data: [
			{ offset: JUMPS, bytes: jumps },
			{ offset: CODE, bytes: code },
		],
	})
	return { wasm, traces: program.traces.size, unsupported: [...program.unsupported].sort((a, b) => a - b) }
}
