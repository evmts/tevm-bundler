// Replaces the WebAssembly instructions memory.copy and memory.fill by calls to plain loops.
//   node lower.mjs IN OUT
//
// Node 26.15.1 on a 64-bit ARM processor with FEAT_MOPS compiles both instructions to
// `cpy*`/`set*` sequences, which leave zero in the length register, and then keeps using that
// register as the length. The result is silently wrong output. A module without these two
// instructions gives the same bytes everywhere. Rust's prebuilt standard library contains
// them, so no compiler flag removes them.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const leb = (/** @type {number} */ n) => {
	const out = []
	do {
		out.push((n & 0x7f) | (n > 0x7f ? 0x80 : 0))
		n >>>= 7
	} while (n)
	return out
}

/** How many LEB128 numbers follow an opcode. Opcodes that need more care are handled below. */
const numbers = (/** @type {number} */ op) => {
	if ((op >= 0x02 && op <= 0x04) || op === 0x0c || op === 0x0d || op === 0x10 || op === 0xd0 || op === 0xd2) return 1
	if (op === 0x11 || (op >= 0x28 && op <= 0x3e)) return 2
	if ((op >= 0x20 && op <= 0x26) || (op >= 0x3f && op <= 0x42)) return 1
	if (op <= 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b) return 0
	if (op >= 0x45 && op <= 0xc4) return 0
	throw new Error(`Unexpected opcode 0x${op.toString(16)}`)
}
const PREFIXED = [0, 0, 0, 0, 0, 0, 0, 0, 2, 1, 2, 1, 2, 1, 2, 1, 1, 1]

const get = (i) => [0x20, i]
const set = (i) => [0x21, i]
const i32 = (n) => [0x41, n]
const [add, sub, geu, ltu] = [[0x6a], [0x6b], [0x4f], [0x49]]
const load8 = [0x29, 0, 0]
const store8 = [0x37, 0, 0]
const load1 = [0x2d, 0, 0]
const store1 = [0x3a, 0, 0]
/** while (n >= size) body, for local 2 = n */
const loop = (size, body) => [
	0x02,
	0x40,
	0x03,
	0x40,
	...get(2),
	...i32(size),
	...ltu,
	0x0d,
	1,
	...body,
	0x0c,
	0,
	0x0b,
	0x0b,
]
const move = (i, size) => [...get(i), ...i32(size), ...add, ...set(i)]
const shrink = (size) => [...get(2), ...i32(size), ...sub, ...set(2)]
const at = (i) => [...get(i), ...get(2), ...add]
const forward = (size, load, store) =>
	loop(size, [...get(0), ...get(1), ...load, ...store, ...move(0, size), ...move(1, size), ...shrink(size)])
const backward = (size, load, store) => loop(size, [...shrink(size), ...at(0), ...at(1), ...load, ...store])
// copy(to, from, n): backward only when the start of `to` lies inside the source.
const COPY = [
	0,
	...get(0),
	...get(1),
	...sub,
	...get(2),
	...geu,
	0x04,
	0x40,
	...forward(8, load8, store8),
	...forward(1, load1, store1),
	0x05,
	...backward(8, load8, store8),
	...backward(1, load1, store1),
	0x0b,
	0x0b,
]
// fill(to, value, n), with the value repeated eight times in local 3
const REPEAT = [0x42, 0x81, 0x82, 0x84, 0x88, 0x90, 0xa0, 0xc0, 0x80, 0x01] // 0x0101010101010101
const FILL = [
	1,
	1,
	0x7e,
	...get(1),
	0x41,
	0xff,
	0x01,
	0x71,
	0xad,
	...REPEAT,
	0x7e,
	...set(3),
	...loop(8, [...get(0), ...get(3), ...store8, ...move(0, 8), ...shrink(8)]),
	...loop(1, [...get(0), ...get(1), ...store1, ...move(0, 1), ...shrink(1)]),
	0x0b,
]

/** @param {Uint8Array} wasm */
export const lower = (wasm) => {
	let p = 8
	const number = () => {
		let n = 0
		for (let shift = 0; ; shift += 7) {
			const b = wasm[p++]
			n += (b & 0x7f) * 2 ** shift
			if (b < 0x80) return n
		}
	}
	const sections = []
	while (p < wasm.length) {
		const id = wasm[p++]
		const size = number()
		sections.push({ id, start: p, end: p + size })
		p += size
	}
	const section = (id) => sections.find((s) => s.id === id)
	const count = (id) => {
		p = section(id).start
		return { n: number(), rest: p }
	}
	if (section(2)) throw new Error('Imports are not supported')
	const type = count(1)
	const func = count(3)
	const helpers = [func.n, func.n + 1] // indexes of copy and fill
	const found = [0, 0]

	const code = count(10)
	const bodies = [...leb(code.n + 2)]
	p = code.rest
	for (let i = 0; i < code.n; i++) {
		const size = number()
		const end = p + size
		let kept = p
		const out = []
		const flush = (to) => {
			for (let k = kept; k < to; k++) out.push(wasm[k])
		}
		for (let groups = number(); groups > 0; groups--) {
			number()
			p++
		}
		while (p < end) {
			const from = p
			const op = wasm[p++]
			if (op === 0x43) p += 4
			else if (op === 0x44) p += 8
			else if (op === 0x0e) for (let k = number() + 1; k > 0; k--) number()
			else if (op === 0x1c) for (let k = number(); k > 0; k--) number()
			else if (op === 0xfc) {
				const sub = number()
				for (let k = PREFIXED[sub]; k > 0; k--) number()
				if (sub === 10 || sub === 11) {
					flush(from)
					out.push(0x10, ...leb(helpers[sub - 10]))
					found[sub - 10]++
					kept = p
				}
			} else for (let k = numbers(op); k > 0; k--) number()
		}
		if (p !== end) throw new Error(`Function ${i} was not decoded correctly`)
		flush(end)
		bodies.push(...leb(out.length))
		for (const b of out) bodies.push(b)
	}
	for (const body of [COPY, FILL]) bodies.push(...leb(body.length), ...body)

	const extended = {
		1: [...leb(type.n + 1), ...wasm.subarray(type.rest, section(1).end), 0x60, 3, 0x7f, 0x7f, 0x7f, 0],
		3: [...leb(func.n + 2), ...wasm.subarray(func.rest, section(3).end), ...leb(type.n), ...leb(type.n)],
		10: bodies,
	}
	const out = [...wasm.subarray(0, 8)]
	for (const { id, start, end } of sections) {
		if (id === 0) continue
		const body = extended[id] ?? wasm.subarray(start, end)
		out.push(id, ...leb(body.length))
		for (const b of body) out.push(b)
	}
	return { wasm: Uint8Array.from(out), found }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	const [from, to] = process.argv.slice(2)
	const { wasm, found } = lower(fs.readFileSync(from))
	new WebAssembly.Module(wasm)
	if (lower(wasm).found.some(Boolean)) throw new Error('A bulk memory instruction is left')
	fs.writeFileSync(to, wasm)
	console.log(`${to}: ${wasm.length} bytes, replaced ${found[0]} memory.copy and ${found[1]} memory.fill`)
}
