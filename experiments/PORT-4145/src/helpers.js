import {
	CHECKPOINT,
	DIVISION,
	INSERTED,
	JOURNAL,
	MEMO,
	MEMORY,
	SCRATCH,
	SHIFT,
	SLOT_COUNT,
	SLOT_SIZE,
	SLOTS,
	STACK,
	STATUS,
} from './layout.js'
import { Fn, I32, I64 } from './wasm.js'

/** Mutable globals, in index order. */
export const G = {
	gas: 0,
	sp: 1,
	msize: 2,
	cdLen: 3,
	refund: 4,
	tx: 5,
	ck: 6,
	status: 7,
	journal: 8,
	ckJournal: 9,
	used: 10,
	detail: 11,
	retPtr: 12,
	retLen: 13,
	ckUsed: 14,
}
export const GLOBAL_TYPES = Object.keys(G).map((k) => ({ type: k === 'gas' || k === 'refund' ? I64 : I32 }))

export const EXPORTED = ['run', 'rollback', 'snapshot', 'reset', 'poke']

export const IMPORTS = [
	{ name: 'keccak', params: [I32, I32], results: [] },
	{ name: 'log', params: [I32, I32, I32], results: [] },
	{ name: 'host', params: [I32], results: [] },
]
export const KECCAK = 0
export const LOG = 1
export const HOST = 2

const NAMES = [
	'fail',
	'charge',
	'expand',
	'range',
	'copy',
	'mul',
	'udiv',
	'umod',
	'shr',
	'shl',
	'expGas',
	'find',
	'touch',
	'sload',
	'sstore',
	'tload',
	'tstore',
	'sha3',
	'run',
	'rollback',
	'snapshot',
	'reset',
	'poke',
]
/** Function index of every helper. */
export const F = Object.fromEntries(NAMES.map((n, i) => [n, i + IMPORTS.length]))
export const HELPER_COUNT = NAMES.length

export const get = (i) => ['get', i]
export const set = (i, e) => ['set', i, e]
export const g = (n) => ['global.get', G[n]]
export const gset = (n, e) => ['global.set', G[n], e]
export const n32 = (v) => ['i32', v]
export const n64 = (v) => ['i64', BigInt(v)]
export const call = (n, ...args) => ['call', F[n], ...args]
export const fail = (code, detail = 0) => call('fail', n32(code), n32(detail))
const or = (first, ...rest) => rest.reduce((a, b) => ['i64.or', a, b], first)
const ext = (e) => ['i64.extend_u', e]
const W4 = [I64, I64, I64, I64]
const loadWord = (offset, base) => [0, 1, 2, 3].map((i) => ['i64.load', offset + i * 8, base])
const storeWord = (offset, base, limbs) => limbs.map((l, i) => ['i64.store', offset + i * 8, base, l])
const copyWord = (to, from, base) => [
	['v128.store', to, base, ['v128.load', from, base]],
	['v128.store', to + 16, base, ['v128.load', from + 16, base]],
]
const isZeroAt = (offset, base) => ['i64.eqz', or(...loadWord(offset, base))]
const wordsEqual = (offset, base, other) =>
	[0, 1, 2, 3].map((i) => ['i64.xor', ['i64.load', offset + i * 8, base], other[i]]).reduce((a, b) => ['i64.or', a, b])

/** Loads a big-endian EVM word as four little-endian limbs. */
const loadBE = (address) => {
	const high = ['reverse', ['v128.load', 0, address]]
	const low = ['reverse', ['v128.load', 16, address]]
	return [
		['lane', 0, low],
		['lane', 1, low],
		['lane', 0, high],
		['lane', 1, high],
	]
}

// Slot field offsets.
const CUR = 32
const ORIG = 64
const SAVED = 96
const TX = 128
const CK = 132
const TAG = 136

/** (lo, hi) of a 64x64 multiply, assigned to two locals. */
const mulWide = (f, a, b, lo, hi) => {
	const [al, ah, bl, bh, mid, mid2] = f.wide
	const low = (e) => ['i64.and', e, n64(0xffffffffn)]
	const high = (e) => ['i64.shr_u', e, n64(32)]
	return [
		set(al, low(a)),
		set(ah, high(a)),
		set(bl, low(b)),
		set(bh, high(b)),
		set(mid, ['i64.add', ['i64.mul', get(ah), get(bl)], high(['i64.mul', get(al), get(bl)])]),
		set(mid2, ['i64.add', ['i64.mul', get(al), get(bh)], low(get(mid))]),
		set(lo, ['i64.mul', a, b]),
		set(hi, ['i64.add', ['i64.add', ['i64.mul', get(ah), get(bh)], high(get(mid))], high(get(mid2))]),
	]
}

const buildMul = () => {
	const f = new Fn([...W4, ...W4], W4)
	f.wide = Array.from({ length: 6 }, () => f.local())
	const r = Array.from({ length: 4 }, () => f.local())
	const lo = f.local()
	const hi = f.local()
	const carry = f.local()
	const t = f.local()
	const a = [0, 1, 2, 3].map(get)
	const b = [4, 5, 6, 7].map(get)
	f.push([
		'if',
		['i64.eqz', or(a[1], a[2], a[3], b[1], b[2], b[3])],
		[...mulWide(f, a[0], b[0], lo, hi), ['return', get(lo), get(hi), n64(0), n64(0)]],
	])
	// Schoolbook multiplication, row by row, truncated to 256 bits.
	for (let i = 0; i < 4; i++) {
		const row = [set(carry, n64(0))]
		for (let j = 0; i + j < 4; j++) {
			if (i + j === 3) {
				row.push(set(r[3], ['i64.add', get(r[3]), ['i64.add', ['i64.mul', a[i], b[j]], get(carry)]]))
				break
			}
			row.push(
				...mulWide(f, a[i], b[j], lo, hi),
				set(t, ['i64.add', get(lo), get(carry)]),
				set(hi, ['i64.add', get(hi), ext(['i64.lt_u', get(t), get(carry)])]),
				set(r[i + j], ['i64.add', get(r[i + j]), get(t)]),
				set(carry, ['i64.add', get(hi), ext(['i64.lt_u', get(r[i + j]), get(t)])]),
			)
		}
		f.push(['if', ['i64.ne', a[i], n64(0)], row])
	}
	f.push(...r.map(get))
	return f
}

/**
 * Unsigned 256-bit division: 64-bit fast path, single-digit short division, then
 * schoolbook long division over 32-bit digits with a normalised divisor.
 */
const buildDivision = (wantRemainder) => {
	const f = new Fn([...W4, ...W4], W4)
	const a = [0, 1, 2, 3].map(get)
	const b = [4, 5, 6, 7].map(get)
	const zero = [n64(0), n64(0), n64(0)]
	f.push(
		['if', ['i64.eqz', or(...b)], [['return', n64(0), ...zero]]],
		[
			'if',
			['i64.eqz', or(a[1], a[2], a[3], b[1], b[2], b[3])],
			[['return', [wantRemainder ? 'i64.rem_u' : 'i64.div_u', a[0], b[0]], ...zero]],
		],
	)
	const rem = f.local()
	const t = f.local()
	const q = [f.local(), f.local(), f.local(), f.local()]
	const short = []
	for (let i = 3; i >= 0; i--) {
		short.push(
			set(t, ['i64.or', ['i64.shl', get(rem), n64(32)], ['i64.shr_u', a[i], n64(32)]]),
			set(q[i], ['i64.shl', ['i64.div_u', get(t), b[0]], n64(32)]),
			set(rem, ['i64.rem_u', get(t), b[0]]),
			set(t, ['i64.or', ['i64.shl', get(rem), n64(32)], ['i64.and', a[i], n64(0xffffffffn)]]),
			set(q[i], ['i64.or', get(q[i]), ['i64.div_u', get(t), b[0]]]),
			set(rem, ['i64.rem_u', get(t), b[0]]),
		)
	}
	short.push(['return', ...(wantRemainder ? [get(rem), ...zero] : q.map(get))])
	f.push(['if', ['i64.eqz', or(b[1], b[2], b[3], ['i64.shr_u', b[0], n64(32)])], short])

	// Digits live in memory: U (9 digits), V (8 digits), Q (8 digits).
	const U = DIVISION
	const V = DIVISION + 48
	const Q = DIVISION + 96
	const n = f.local(I32) // byte length of the divisor (4 * digits)
	const j = f.local(I32)
	const i = f.local(I32)
	const s = f.local()
	const top = f.local()
	const next = f.local()
	const qhat = f.local()
	const rhat = f.local()
	const carry = f.local()
	const borrow = f.local()
	const digit = (base, e) => ext(['i32.load', base, e])
	const put = (base, e, v) => ['i32.store', base, e, ['i32.wrap', v]]
	const add4 = (e) => ['i32.add', e, n32(4)]
	const mask = (e) => ['i64.and', e, n64(0xffffffffn)]
	f.push(
		...storeWord(Q, n32(0), [n64(0), ...zero]),
		// Locate the most significant divisor digit.
		...storeWord(V, n32(0), b),
		set(n, n32(32)),
		['loop', [['if', ['i32.eqz', ['i32.load', V - 4, get(n)]], [set(n, ['i32.sub', get(n), n32(4)]), ['br', 1]]]]],
		set(s, ['i64.sub', ['i64.clz', ext(['i32.load', V - 4, get(n)])], n64(32)]),
		// Normalise: shift both operands left by s < 32 bits.
	)
	const shiftLeft = (base, limbs) => {
		const out = []
		for (let k = 0; k < 4; k++) {
			const below = k ? ['i64.shr_u', ['i64.shr_u', limbs[k - 1], n64(1)], ['i64.sub', n64(63), get(s)]] : n64(0)
			out.push(['i64.store', base + k * 8, n32(0), ['i64.or', ['i64.shl', limbs[k], get(s)], below]])
		}
		return out
	}
	f.push(
		...shiftLeft(V, b),
		...shiftLeft(U, a),
		['i64.store', U + 32, n32(0), ['i64.shr_u', ['i64.shr_u', a[3], n64(1)], ['i64.sub', n64(63), get(s)]]],
		set(top, digit(V - 4, get(n))),
		set(next, digit(V - 8, get(n))),
		set(j, ['i32.sub', n32(32), get(n)]),
		[
			'loop',
			[
				// Estimate the quotient digit from the top two dividend digits.
				set(t, [
					'i64.or',
					['i64.shl', digit(U, ['i32.add', get(j), get(n)]), n64(32)],
					digit(U - 4, ['i32.add', get(j), get(n)]),
				]),
				set(qhat, ['i64.div_u', get(t), get(top)]),
				set(rhat, ['i64.rem_u', get(t), get(top)]),
				[
					'block',
					[
						[
							'loop',
							[
								[
									'br_if',
									1,
									[
										'i32.eqz',
										[
											'i32.or',
											['i64.ne', ['i64.shr_u', get(qhat), n64(32)], n64(0)],
											[
												'i64.gt_u',
												['i64.mul', get(qhat), get(next)],
												[
													'i64.or',
													['i64.shl', get(rhat), n64(32)],
													digit(U, ['i32.sub', ['i32.add', get(j), get(n)], n32(8)]),
												],
											],
										],
									],
								],
								set(qhat, ['i64.sub', get(qhat), n64(1)]),
								set(rhat, ['i64.add', get(rhat), get(top)]),
								['br_if', 0, ['i64.eqz', ['i64.shr_u', get(rhat), n64(32)]]],
							],
						],
					],
				],
				// Multiply and subtract.
				set(carry, n64(0)),
				set(borrow, n64(0)),
				set(i, n32(0)),
				[
					'loop',
					[
						set(t, ['i64.add', ['i64.mul', get(qhat), digit(V, get(i))], get(carry)]),
						set(carry, ['i64.shr_u', get(t), n64(32)]),
						set(rem, ['i64.sub', ['i64.sub', digit(U, ['i32.add', get(i), get(j)]), mask(get(t))], get(borrow)]),
						put(U, ['i32.add', get(i), get(j)], get(rem)),
						set(borrow, ['i64.shr_u', get(rem), n64(63)]),
						set(i, add4(get(i))),
						['br_if', 0, ['i32.lt_u', get(i), get(n)]],
					],
				],
				set(rem, ['i64.sub', ['i64.sub', digit(U, ['i32.add', get(j), get(n)]), get(carry)], get(borrow)]),
				put(U, ['i32.add', get(j), get(n)], get(rem)),
				// The estimate was one too large: add the divisor back.
				[
					'if',
					['i64.lt_s', get(rem), n64(0)],
					[
						set(qhat, ['i64.sub', get(qhat), n64(1)]),
						set(carry, n64(0)),
						set(i, n32(0)),
						[
							'loop',
							[
								set(t, ['i64.add', ['i64.add', digit(U, ['i32.add', get(i), get(j)]), digit(V, get(i))], get(carry)]),
								put(U, ['i32.add', get(i), get(j)], get(t)),
								set(carry, ['i64.shr_u', get(t), n64(32)]),
								set(i, add4(get(i))),
								['br_if', 0, ['i32.lt_u', get(i), get(n)]],
							],
						],
						put(U, ['i32.add', get(j), get(n)], ['i64.add', digit(U, ['i32.add', get(j), get(n)]), get(carry)]),
					],
				],
				put(Q, get(j), get(qhat)),
				['if', get(j), [set(j, ['i32.sub', get(j), n32(4)]), ['br', 1]]],
			],
		],
	)
	if (!wantRemainder) f.push(...loadWord(Q, n32(0)))
	else {
		// Undo the normalisation.
		const u = [0, 1, 2, 3, 4].map((k) => ['i64.load', U + k * 8, n32(0)])
		for (let k = 0; k < 4; k++)
			f.push([
				'i64.or',
				['i64.shr_u', u[k], get(s)],
				['i64.shl', ['i64.shl', u[k + 1], n64(1)], ['i64.sub', n64(63), get(s)]],
			])
	}
	return f
}

/** Variable shifts by 0..255 bits: byte part by unaligned load, bit part by limb. */
const buildShift = (left) => {
	const f = new Fn([...W4, I64], W4)
	const at = f.local(I32)
	const r = f.local()
	const rest = ['i64.sub', n64(63), get(r)]
	const bytes = ['i32.wrap', ['i64.shr_u', get(4), n64(3)]]
	f.push(set(r, ['i64.and', get(4), n64(7)]))
	if (left) {
		f.push(
			...storeWord(SHIFT, n32(0), [n64(0), n64(0), n64(0), n64(0)]),
			['i64.store', SHIFT + 32, n32(0), n64(0)],
			...storeWord(SHIFT + 40, n32(0), [0, 1, 2, 3].map(get)),
			set(at, ['i32.sub', n32(SHIFT + 32), bytes]),
		)
		for (let i = 0; i < 4; i++)
			f.push([
				'i64.or',
				['i64.shl', ['i64.load', 8 + i * 8, get(at)], get(r)],
				['i64.shr_u', ['i64.shr_u', ['i64.load', i * 8, get(at)], n64(1)], rest],
			])
	} else {
		f.push(
			...storeWord(SHIFT, n32(0), [0, 1, 2, 3].map(get)),
			...storeWord(SHIFT + 32, n32(0), [n64(0), n64(0), n64(0), n64(0)]),
			['i64.store', SHIFT + 64, n32(0), n64(0)],
			set(at, bytes),
		)
		for (let i = 0; i < 4; i++)
			f.push([
				'i64.or',
				['i64.shr_u', ['i64.load', SHIFT + i * 8, get(at)], get(r)],
				['i64.shl', ['i64.shl', ['i64.load', SHIFT + 8 + i * 8, get(at)], n64(1)], rest],
			])
	}
	return f
}

const OUT_OF_GAS = 1

const builders = {
	fail() {
		const f = new Fn([I32, I32], [])
		f.push(gset('status', get(0)), gset('detail', get(1)), ['unreachable'])
		return f
	},
	charge() {
		const f = new Fn([I64], [])
		f.push(gset('gas', ['i64.sub', g('gas'), get(0)]), [
			'if',
			['i64.lt_s', g('gas'), n64(0)],
			[fail(STATUS.HALT, OUT_OF_GAS)],
		])
		return f
	},
	/** Grows EVM memory to cover `end` bytes. */
	expand() {
		const f = new Fn([I64], [])
		const w = f.local()
		const old = f.local()
		const cost = (x) => ['i64.add', ['i64.mul', get(x), n64(3)], ['i64.shr_u', ['i64.mul', get(x), get(x)], n64(9)]]
		const bytes = ['i32.shl', ['i32.wrap', get(w)], n32(5)]
		f.push(
			['if', ['i64.gt_u', get(0), n64(1 << 26)], [fail(STATUS.HALT, OUT_OF_GAS)]],
			set(w, ['i64.shr_u', ['i64.add', get(0), n64(31)], n64(5)]),
			set(old, ext(['i32.shr_u', g('msize'), n32(5)])),
			['if', ['i32.eqz', ['i64.gt_u', get(w), get(old)]], [['return']]],
			call('charge', ['i64.sub', cost(w), cost(old)]),
			[
				'if',
				['i32.gt_u', ['i32.add', n32(MEMORY), bytes], ['i32.shl', ['memory.size'], n32(16)]],
				[
					[
						'if',
						['i32.eq', ['memory.grow', ['i32.add', ['i32.shr_u', bytes, n32(16)], n32(1)]], n32(-1)],
						[fail(STATUS.CAPACITY, 1)],
					],
				],
			],
			gset('msize', bytes),
		)
		return f
	},
	/** Validates (offsetHigh, offset, sizeHigh, size) and returns the offset. */
	range() {
		const f = new Fn([I64, I64, I64, I64], [I32])
		const end = f.local()
		f.push(
			['if', ['i64.eqz', or(get(2), get(3))], [['return', n32(0)]]],
			[
				'if',
				['i64.ne', or(get(0), get(2), ['i64.shr_u', get(1), n64(25)], ['i64.shr_u', get(3), n64(25)]), n64(0)],
				[fail(STATUS.HALT, OUT_OF_GAS)],
			],
			set(end, ['i64.add', get(1), get(3)]),
			['if', ['i64.gt_u', get(end), ext(g('msize'))], [call('expand', get(end))]],
			['i32.wrap', get(1)],
		)
		return f
	},
	/** copy(dst, sourceBase, sourceLength, sourceHigh, source, size) with zero fill. */
	copy() {
		const f = new Fn([I32, I32, I32, I64, I64, I32], [])
		const have = f.local(I32)
		const to = ['i32.add', n32(MEMORY), get(0)]
		f.push(
			call('charge', ['i64.mul', ext(['i32.shr_u', ['i32.add', get(5), n32(31)], n32(5)]), n64(3)]),
			[
				'if',
				['i32.and', ['i64.eqz', get(3)], ['i64.lt_u', get(4), ext(get(2))]],
				[
					set(have, ['i32.sub', get(2), ['i32.wrap', get(4)]]),
					['if', ['i32.gt_u', get(have), get(5)], [set(have, get(5))]],
					['memory.copy', to, ['i32.add', get(1), ['i32.wrap', get(4)]], get(have)],
				],
			],
			['memory.fill', ['i32.add', to, get(have)], n32(0), ['i32.sub', get(5), get(have)]],
		)
		return f
	},
	mul: buildMul,
	udiv: () => buildDivision(false),
	umod: () => buildDivision(true),
	shr: () => buildShift(false),
	shl: () => buildShift(true),
	/** EXP charges 50 gas per significant exponent byte. */
	expGas() {
		const f = new Fn(W4, [])
		const size = (i) => ['i64.add', ['i64.shr_u', ['i64.sub', n64(71), ['i64.clz', get(i)]], n64(3)], n64(i * 8)]
		for (let i = 3; i >= 0; i--)
			f.push(['if', ['i64.ne', get(i), n64(0)], [call('charge', ['i64.mul', size(i), n64(50)]), ['return']]])
		return f
	},
	/** Finds or inserts the slot for (key, tag). */
	find() {
		const f = new Fn([...W4, I32], [I32])
		const h = f.local(I32)
		const p = f.local(I32)
		const tag = f.local(I32)
		const mix = [
			'i64.xor',
			['i64.xor', get(0), ['i64.mul', get(1), n64(0x9e3779b97f4a7c15n)]],
			['i64.xor', ['i64.mul', get(2), n64(0xc2b2ae3d27d4eb4fn)], ['i64.add', get(3), ext(get(4))]],
		]
		f.push(
			set(h, ['i32.wrap', ['i64.shr_u', ['i64.mul', mix, n64(0xff51afd7ed558ccdn)], n64(49)]]),
			[
				'loop',
				[
					set(p, ['i32.add', n32(SLOTS), ['i32.mul', get(h), n32(SLOT_SIZE)]]),
					set(tag, ['i32.load', TAG, get(p)]),
					[
						'if',
						['i32.eqz', get(tag)],
						[
							// Leave room so probing always terminates.
							['if', ['i32.ge_u', g('used'), n32((SLOT_COUNT * 3) / 4)], [fail(STATUS.CAPACITY, 2)]],
							['i32.store', INSERTED, ['i32.shl', g('used'), n32(2)], get(p)],
							gset('used', ['i32.add', g('used'), n32(1)]),
							...storeWord(0, get(p), [0, 1, 2, 3].map(get)),
							['i32.store', TAG, get(p), get(4)],
							['return', get(p)],
						],
					],
					[
						'if',
						['i32.eq', get(tag), get(4)],
						[['if', ['i64.eqz', wordsEqual(0, get(p), [0, 1, 2, 3].map(get))], [['return', get(p)]]]],
					],
					set(h, ['i32.and', ['i32.add', get(h), n32(1)], n32(SLOT_COUNT - 1)]),
					['br', 0],
				],
			],
			['unreachable'],
		)
		return f
	},
	/** Storage slot for this transaction; the second result is 1 on first (cold) access. */
	touch() {
		const f = new Fn(W4, [I32, I32])
		const p = f.local(I32)
		f.push(
			set(p, call('find', ...[0, 1, 2, 3].map(get), n32(1))),
			['if', ['i32.eq', ['i32.load', TX, get(p)], g('tx')], [['return', get(p), n32(0)]]],
			['i32.store', TX, get(p), g('tx')],
			...copyWord(ORIG, CUR, get(p)),
			['i32.store', JOURNAL, ['i32.shl', g('journal'), n32(2)], get(p)],
			gset('journal', ['i32.add', g('journal'), n32(1)]),
			get(p),
			n32(1),
		)
		return f
	},
	sload() {
		const f = new Fn(W4, W4)
		const p = f.local(I32)
		const cold = f.local(I32)
		f.push(
			['set', [p, cold], call('touch', ...[0, 1, 2, 3].map(get))],
			call('charge', ['select', n64(2100), n64(100), get(cold)]),
			...loadWord(CUR, get(p)),
		)
		return f
	},
	/** EIP-2200 / 2929 / 3529 pricing and refunds. */
	sstore() {
		const f = new Fn([...W4, ...W4], [])
		const p = f.local(I32)
		const cold = f.local(I32)
		const cost = f.local()
		const value = [4, 5, 6, 7].map(get)
		const refund = (n) => gset('refund', ['i64.add', g('refund'), n64(n)])
		const isNewZero = ['i64.eqz', or(...value)]
		const curIsOrig = ['i64.eqz', wordsEqual(CUR, get(p), loadWord(ORIG, get(p)))]
		f.push(
			['if', ['i64.lt_s', g('gas'), n64(2301)], [fail(STATUS.HALT, OUT_OF_GAS)]],
			['set', [p, cold], call('touch', ...[0, 1, 2, 3].map(get))],
			set(cost, ['select', n64(2100), n64(0), get(cold)]),
			[
				'if',
				['i64.eqz', wordsEqual(CUR, get(p), value)],
				[call('charge', ['i64.add', get(cost), n64(100)]), ['return']],
			],
			[
				'if',
				curIsOrig,
				[
					[
						'if',
						isZeroAt(ORIG, get(p)),
						[set(cost, ['i64.add', get(cost), n64(20000)])],
						[set(cost, ['i64.add', get(cost), n64(2900)]), ['if', isNewZero, [refund(4800)]]],
					],
				],
				[
					set(cost, ['i64.add', get(cost), n64(100)]),
					[
						'if',
						['i32.eqz', isZeroAt(ORIG, get(p))],
						[['if', isZeroAt(CUR, get(p)), [refund(-4800)], [['if', isNewZero, [refund(4800)]]]]],
					],
					[
						'if',
						['i64.eqz', wordsEqual(ORIG, get(p), value)],
						[['if', isZeroAt(ORIG, get(p)), [refund(19900)], [refund(2800)]]],
					],
				],
			],
			call('charge', get(cost)),
			// First write since the checkpoint: remember the value to restore.
			[
				'if',
				['i32.ne', ['i32.load', CK, get(p)], g('ck')],
				[
					['i32.store', CK, get(p), g('ck')],
					...copyWord(SAVED, CUR, get(p)),
					['i32.store', CHECKPOINT, ['i32.shl', g('ckJournal'), n32(2)], get(p)],
					gset('ckJournal', ['i32.add', g('ckJournal'), n32(1)]),
				],
			],
			...storeWord(CUR, get(p), value),
		)
		return f
	},
	/** Writes a slot outside any transaction. */
	poke() {
		const f = new Fn([...W4, ...W4], [])
		const p = f.local(I32)
		f.push(set(p, call('find', ...[0, 1, 2, 3].map(get), n32(1))), ...storeWord(CUR, get(p), [4, 5, 6, 7].map(get)))
		return f
	},
	tload() {
		const f = new Fn(W4, W4)
		const p = f.local(I32)
		f.push(
			set(p, call('find', ...[0, 1, 2, 3].map(get), n32(2))),
			['if', ['i32.ne', ['i32.load', TX, get(p)], g('tx')], [['return', n64(0), n64(0), n64(0), n64(0)]]],
			...loadWord(CUR, get(p)),
		)
		return f
	},
	tstore() {
		const f = new Fn([...W4, ...W4], [])
		const p = f.local(I32)
		f.push(
			set(p, call('find', ...[0, 1, 2, 3].map(get), n32(2))),
			['i32.store', TX, get(p), g('tx')],
			...storeWord(CUR, get(p), [4, 5, 6, 7].map(get)),
		)
		return f
	},
	/**
	 * keccak256 is delegated to @noble/hashes. Mapping and array slots hash the same
	 * 32 or 64 bytes again and again, so those digests are remembered.
	 */
	sha3() {
		const f = new Fn([I32, I32], W4)
		const m = f.local(I32)
		const k = Array.from({ length: 8 }, () => f.local())
		const at = f.local(I32)
		const from = ['i32.add', n32(MEMORY), get(0)]
		const isPair = ['i32.eq', get(1), n32(64)]
		const digest = loadBE(n32(SCRATCH + 96))
		f.push(
			call('charge', ['i64.mul', ext(['i32.shr_u', ['i32.add', get(1), n32(31)], n32(5)]), n64(6)]),
			set(at, from),
			[
				'if',
				['i32.eqz', ['i32.or', isPair, ['i32.eq', get(1), n32(32)]]],
				[
					['call', KECCAK, get(at), get(1)],
					['return', ...digest],
				],
			],
			...[0, 1, 2, 3].map((i) => set(k[i], ['i64.load', i * 8, get(at)])),
			['if', isPair, [0, 1, 2, 3].map((i) => set(k[i + 4], ['i64.load', 32 + i * 8, get(at)]))],
			set(m, [
				'i32.add',
				n32(MEMO),
				[
					'i32.shl',
					[
						'i32.wrap',
						[
							'i64.shr_u',
							[
								'i64.mul',
								k
									.map((l, i) => ['i64.mul', get(l), n64(0x9e3779b97f4a7c15n + BigInt(i) * 0x2545f4914f6cdd1en)])
									.reduce((x, y) => ['i64.xor', x, y]),
								n64(0xff51afd7ed558ccdn),
							],
							n64(52),
						],
					],
					n32(7),
				],
			]),
			[
				'if',
				[
					'i32.eqz',
					[
						'i32.and',
						['i32.eq', ['i32.load', 96, get(m)], get(1)],
						[
							'i64.eqz',
							k.map((l, i) => ['i64.xor', get(l), ['i64.load', i * 8, get(m)]]).reduce((x, y) => ['i64.or', x, y]),
						],
					],
				],
				[
					['call', KECCAK, get(at), get(1)],
					...k.map((l, i) => ['i64.store', i * 8, get(m), get(l)]),
					...storeWord(64, get(m), digest),
					['i32.store', 96, get(m), get(1)],
				],
			],
			...loadWord(64, get(m)),
		)
		return f
	},
	/** run(calldataLength, gasLimit) -> 1 success, 2 revert; anything else traps. */
	run() {
		const f = new Fn([I32, I32], [I32])
		const next = f.local(I32)
		f.push(
			['memory.fill', n32(MEMORY), n32(0), g('msize')],
			gset('msize', n32(0)),
			gset('cdLen', get(0)),
			gset('gas', ext(get(1))),
			gset('refund', n64(0)),
			gset('status', n32(0)),
			gset('journal', n32(0)),
			gset('retLen', n32(0)),
			gset('tx', ['i32.add', g('tx'), n32(1)]),
			gset('sp', n32(STACK)),
			['loop', [['br_if', 0, ['i32.ge_s', ['tee', next, ['call_indirect', 0, get(next)]], n32(0)]]]],
			['if', ['i32.eq', get(next), n32(-2)], [call('rollback'), ['return', n32(2)]]],
			n32(1),
		)
		return f
	},
	/** Restores every slot the current transaction touched. */
	rollback() {
		const f = new Fn([], [])
		const p = f.local(I32)
		f.push([
			'loop',
			[
				[
					'if',
					g('journal'),
					[
						gset('journal', ['i32.sub', g('journal'), n32(1)]),
						set(p, ['i32.load', JOURNAL, ['i32.shl', g('journal'), n32(2)]]),
						...copyWord(CUR, ORIG, get(p)),
						['br', 1],
					],
				],
			],
		])
		return f
	},
	snapshot() {
		const f = new Fn([], [])
		f.push(gset('ck', ['i32.add', g('ck'), n32(1)]), gset('ckJournal', n32(0)), gset('ckUsed', g('used')))
		return f
	},
	/** Back to the snapshot in time proportional to the slots written since. */
	reset() {
		const f = new Fn([], [])
		const p = f.local(I32)
		f.push(
			[
				'loop',
				[
					[
						'if',
						g('ckJournal'),
						[
							gset('ckJournal', ['i32.sub', g('ckJournal'), n32(1)]),
							set(p, ['i32.load', CHECKPOINT, ['i32.shl', g('ckJournal'), n32(2)]]),
							...copyWord(CUR, SAVED, get(p)),
							['i32.store', CK, get(p), n32(0)],
							['br', 1],
						],
					],
				],
			],
			// Last-in-first-out removal is safe for linear probing.
			[
				'loop',
				[
					[
						'if',
						['i32.gt_u', g('used'), g('ckUsed')],
						[
							gset('used', ['i32.sub', g('used'), n32(1)]),
							set(p, ['i32.load', INSERTED, ['i32.shl', g('used'), n32(2)]]),
							['memory.fill', get(p), n32(0), n32(SLOT_SIZE)],
							['br', 1],
						],
					],
				],
			],
		)
		return f
	},
}

export const buildHelpers = () => NAMES.map((n) => builders[n]())
