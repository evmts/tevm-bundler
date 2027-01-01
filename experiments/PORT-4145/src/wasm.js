/**
 * A tiny WebAssembly binary encoder. Code is described as nested arrays
 * (`['i64.add', ['get', 0], ['i64', 1n]]`) and flattened to bytes.
 */

export const I32 = 0x7f
export const I64 = 0x7e
export const V128 = 0x7b

const OPS = {
	unreachable: [0x00],
	return: [0x0f],
	drop: [0x1a],
	select: [0x1b],
	'i32.eqz': [0x45],
	'i32.eq': [0x46],
	'i32.ne': [0x47],
	'i32.lt_u': [0x49],
	'i32.gt_u': [0x4b],
	'i32.le_u': [0x4d],
	'i32.ge_s': [0x4e],
	'i32.ge_u': [0x4f],
	'i32.clz': [0x67],
	'i32.add': [0x6a],
	'i32.sub': [0x6b],
	'i32.mul': [0x6c],
	'i32.and': [0x71],
	'i32.or': [0x72],
	'i32.shl': [0x74],
	'i32.shr_u': [0x76],
	'i64.eqz': [0x50],
	'i64.eq': [0x51],
	'i64.ne': [0x52],
	'i64.lt_s': [0x53],
	'i64.lt_u': [0x54],
	'i64.gt_u': [0x56],
	'i64.ge_u': [0x5a],
	'i64.clz': [0x79],
	'i64.add': [0x7c],
	'i64.sub': [0x7d],
	'i64.mul': [0x7e],
	'i64.div_u': [0x80],
	'i64.rem_u': [0x82],
	'i64.and': [0x83],
	'i64.or': [0x84],
	'i64.xor': [0x85],
	'i64.shl': [0x86],
	'i64.shr_s': [0x87],
	'i64.shr_u': [0x88],
	'i32.wrap': [0xa7],
	'i64.extend_u': [0xad],
	'memory.copy': [0xfc, 10, 0, 0],
	'memory.fill': [0xfc, 11, 0],
	'memory.size': [0x3f, 0],
	'memory.grow': [0x40, 0],
}

/** Memory operations take a static offset as their second element. */
const MEM = {
	'i32.load': [[0x28], 2],
	'i64.load': [[0x29], 3],
	'i32.load16_u': [[0x2f], 1],
	'i32.store': [[0x36], 2],
	'i64.store': [[0x37], 3],
	'i32.store8': [[0x3a], 0],
	'v128.load': [[0xfd, 0], 0],
	'v128.store': [[0xfd, 11], 0],
}

const uleb = (out, value) => {
	let v = value >>> 0
	do {
		const byte = v & 0x7f
		v >>>= 7
		out.push(v ? byte | 0x80 : byte)
	} while (v)
}

const sleb = (out, value) => {
	let v = BigInt(value)
	for (;;) {
		const byte = Number(v & 0x7fn)
		v >>= 7n
		if ((v === 0n && !(byte & 0x40)) || (v === -1n && byte & 0x40)) {
			out.push(byte)
			return
		}
		out.push(byte | 0x80)
	}
}

const emitAll = (out, list) => {
	for (const e of list) emit(out, e)
}

const emit = (out, e) => {
	const op = e[0]
	const plain = OPS[op]
	if (plain) {
		for (let i = 1; i < e.length; i++) emit(out, e[i])
		for (const byte of plain) out.push(byte)
		return
	}
	const mem = MEM[op]
	if (mem) {
		for (let i = 2; i < e.length; i++) emit(out, e[i])
		for (const byte of mem[0]) out.push(byte)
		out.push(mem[1])
		uleb(out, e[1])
		return
	}
	switch (op) {
		case 'get':
			out.push(0x20)
			uleb(out, e[1])
			return
		case 'set':
			// ['set', i, value], or ['set', [i, j], call] to pop several results
			if (e[2]) emit(out, e[2])
			for (const local of [e[1]].flat().reverse()) {
				out.push(0x21)
				uleb(out, local)
			}
			return
		case 'tee':
			emit(out, e[2])
			out.push(0x22)
			uleb(out, e[1])
			return
		case 'global.get':
			out.push(0x23)
			uleb(out, e[1])
			return
		case 'global.set':
			emit(out, e[2])
			out.push(0x24)
			uleb(out, e[1])
			return
		case 'i32':
			out.push(0x41)
			sleb(out, e[1] | 0)
			return
		case 'i64':
			out.push(0x42)
			sleb(out, BigInt.asIntN(64, BigInt(e[1])))
			return
		case 'call':
			for (let i = 2; i < e.length; i++) emit(out, e[i])
			out.push(0x10)
			uleb(out, e[1])
			return
		case 'call_indirect':
			// ['call_indirect', typeIndex, tableIndexExpression]
			emit(out, e[2])
			out.push(0x11)
			uleb(out, e[1])
			out.push(0)
			return
		case 'if':
			emit(out, e[1])
			out.push(0x04, 0x40)
			emitAll(out, e[2])
			if (e[3]) {
				out.push(0x05)
				emitAll(out, e[3])
			}
			out.push(0x0b)
			return
		case 'block':
		case 'loop':
			out.push(op === 'loop' ? 0x03 : 0x02, 0x40)
			emitAll(out, e[1])
			out.push(0x0b)
			return
		case 'br':
			out.push(0x0c)
			uleb(out, e[1])
			return
		case 'br_if':
			emit(out, e[2])
			out.push(0x0d)
			uleb(out, e[1])
			return
		case 'reverse':
			// Byte-reverse a vector; the shuffle's second operand is an unused zero vector.
			emit(out, e[1])
			out.push(0xfd, 12, ...new Array(16).fill(0), 0xfd, 13)
			for (let i = 15; i >= 0; i--) out.push(i)
			return
		case 'lane':
			emit(out, e[2])
			out.push(0xfd, 29, e[1])
			return
		case 'pair':
			// Build a vector from (low, high) 64-bit lanes.
			emit(out, e[1])
			out.push(0xfd, 18)
			emit(out, e[2])
			out.push(0xfd, 30, 1)
			return
		default:
			throw new Error(`unknown wasm op ${op}`)
	}
}

export class Fn {
	constructor(params, results) {
		this.params = params
		this.results = results
		this.locals = []
		this.body = []
		this.count = params.length
	}
	local(type = I64) {
		this.locals.push(type)
		return this.count++
	}
	push(...statements) {
		for (const s of statements) emit(this.body, s)
	}
	encode() {
		const out = []
		const runs = []
		for (const type of this.locals) {
			const last = runs[runs.length - 1]
			if (last && last[1] === type) last[0]++
			else runs.push([1, type])
		}
		uleb(out, runs.length)
		for (const [n, type] of runs) {
			uleb(out, n)
			out.push(type)
		}
		for (const byte of this.body) out.push(byte)
		out.push(0x0b)
		return out
	}
}

const text = new TextEncoder()
const name = (out, s) => {
	const bytes = text.encode(s)
	uleb(out, bytes.length)
	out.push(...bytes)
}

/**
 * @param {{ imports: Array<{name: string, params: number[], results: number[]}>, fns: Fn[], globals: Array<{type: number}>, exports: Array<{name: string, kind: number, index: number}>, table: number[], pages: number, data: Array<{offset: number, bytes: Uint8Array}> }} m
 * @returns {Uint8Array}
 */
export const encodeModule = ({ imports, fns, globals, exports, table, pages, data }) => {
	const types = []
	const typeIndex = (params, results) => {
		const key = `${params}|${results}`
		let i = types.findIndex((t) => t.key === key)
		if (i < 0) i = types.push({ key, params, results }) - 1
		return i
	}
	// Type 0 is always the trace signature, so `call_indirect` can name it.
	typeIndex([], [I32])
	const importTypes = imports.map((f) => typeIndex(f.params, f.results))
	const fnTypes = fns.map((f) => typeIndex(f.params, f.results))

	const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
	const chunks = []
	const section = (id, build) => {
		const body = []
		build(body)
		const head = [id]
		uleb(head, body.length)
		chunks.push(Uint8Array.from(head), Uint8Array.from(body))
	}
	section(1, (b) => {
		uleb(b, types.length)
		for (const t of types) {
			b.push(0x60)
			uleb(b, t.params.length)
			b.push(...t.params)
			uleb(b, t.results.length)
			b.push(...t.results)
		}
	})
	section(2, (b) => {
		uleb(b, imports.length)
		imports.forEach((f, i) => {
			name(b, 'env')
			name(b, f.name)
			b.push(0)
			uleb(b, importTypes[i])
		})
	})
	section(3, (b) => {
		uleb(b, fns.length)
		for (const t of fnTypes) uleb(b, t)
	})
	section(4, (b) => {
		b.push(1, 0x70, 0)
		uleb(b, table.length)
	})
	section(5, (b) => {
		b.push(1, 0)
		uleb(b, pages)
	})
	section(6, (b) => {
		uleb(b, globals.length)
		for (const g of globals) b.push(g.type, 1, g.type === I32 ? 0x41 : 0x42, 0, 0x0b)
	})
	section(7, (b) => {
		uleb(b, exports.length)
		for (const e of exports) {
			name(b, e.name)
			b.push(e.kind)
			uleb(b, e.index)
		}
	})
	section(9, (b) => {
		b.push(1, 0, 0x41, 0, 0x0b)
		uleb(b, table.length)
		for (const f of table) uleb(b, f)
	})
	section(10, (b) => {
		uleb(b, fns.length)
		for (const f of fns) {
			const code = f.encode()
			uleb(b, code.length)
			for (const byte of code) b.push(byte)
		}
	})
	section(11, (b) => {
		uleb(b, data.length)
		for (const d of data) {
			b.push(0, 0x41)
			sleb(b, d.offset)
			b.push(0x0b)
			uleb(b, d.bytes.length)
			for (const byte of d.bytes) b.push(byte)
		}
	})
	const total = chunks.reduce((n, c) => n + c.length, out.length)
	const bytes = new Uint8Array(total)
	bytes.set(out)
	let at = out.length
	for (const c of chunks) {
		bytes.set(c, at)
		at += c.length
	}
	return bytes
}
