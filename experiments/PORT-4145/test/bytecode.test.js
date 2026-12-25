import { expect, test } from 'bun:test'
import { toHex } from '../src/engine.js'
import { compare, compareStorage, createNative, Oracle, random } from './oracle.js'

const RUNS = Number(process.env.FUZZ_RUNS ?? 400)
const SEED = Number(process.env.FUZZ_SEED ?? 4145)

const push = (v) => {
	const hex = v.toString(16)
	const bytes = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex')
	return [0x5f + bytes.length, ...bytes]
}
const BINARY = [1, 2, 3, 4, 5, 6, 7, 10, 11, 16, 17, 18, 19, 20, 22, 23, 24, 26, 27, 28, 29]
const UNARY = [0x15, 0x19, 0x1e, 0x35, 0x51, 0x54, 0x5c]
const ZERO_ARG = [0x30, 0x32, 0x33, 0x34, 0x36, 0x38, 0x3a, 0x3d, 0x42, 0x43, 0x45, 0x46, 0x48, 0x58, 0x59, 0x5a, 0x5f]

/** A random straight-line program with forward branches, ending by returning its whole stack. */
const program = (r) => {
	const code = []
	let depth = 0
	const small = () => BigInt(r.int(300))
	const need = (n) => {
		while (depth < n) {
			// Mix constants with calldata words so nothing is hidden by constant folding.
			if (r.int(2)) code.push(...push(r.word()))
			else code.push(...push(BigInt(r.int(8) * 32)), 0x35)
			depth++
		}
	}
	const steps = 5 + r.int(60)
	for (let i = 0; i < steps; i++) {
		const kind = r.int(17)
		if (kind < 6) {
			need(2)
			code.push(r.pick(BINARY))
			depth--
		} else if (kind === 6) {
			need(3)
			code.push(r.pick([8, 9]))
			depth -= 2
		} else if (kind === 7) {
			const op = r.pick(UNARY)
			if (op === 0x51 || op === 0x54 || op === 0x5c) {
				code.push(...push(small()))
				depth++
			} else need(1)
			code.push(op)
		} else if (kind === 8) {
			code.push(r.pick(ZERO_ARG))
			depth++
		} else if (kind === 9) {
			need(1)
			code.push(0x80 + r.int(Math.min(depth, 16)))
			depth++
		} else if (kind === 10) {
			need(2)
			code.push(0x90 + r.int(Math.min(depth - 1, 16)))
		} else if (kind === 11) {
			need(1)
			code.push(...push(small()), r.pick([0x52, 0x53, 0x55, 0x5d]))
			depth--
		} else if (kind === 12) {
			code.push(...push(BigInt(r.pick([0, 1, 31, 32, 33, 64, 96, 200]))), ...push(small()), 0x20)
			depth++
		} else if (kind === 13) {
			const source = r.int(4) ? small() : r.word()
			const op = r.pick([0x37, 0x39, 0x5e])
			code.push(...push(small()), ...push(op === 0x5e ? small() : source), ...push(small()), op)
		} else if (kind === 14) {
			const n = r.int(3)
			need(n)
			code.push(...push(small()), ...push(small()), 0xa0 + n)
			depth -= n
		} else if (kind === 15) {
			// Shifts and sign extensions by small constants cross limb boundaries.
			need(1)
			const op = r.pick([0x1b, 0x1c, 0x1d, 0x0b])
			code.push(...push(BigInt(r.int(op === 0x0b ? 34 : 258))), op)
		} else {
			// if (x) { skip a store }
			need(2)
			const body = [...push(r.word()), ...push(small()), r.pick([0x52, 0x55])]
			const at = code.length + 4 + body.length
			code.push(0x61, at >> 8, at & 255, 0x57, ...body, 0x5b)
			depth--
		}
		if (depth > 40) break
	}
	for (let i = 0; i < depth; i++) code.push(...push(BigInt(i * 32)), 0x52)
	code.push(...push(BigInt(Math.max(depth, 1) * 32)), 0x5f, r.int(8) ? 0xf3 : 0xfd)
	return Uint8Array.from(code)
}

test(`random programs match ethereumjs (${RUNS} programs, seed ${SEED})`, async () => {
	const r = random(SEED)
	let succeeded = 0
	let failed = 0
	for (let i = 0; i < RUNS; i++) {
		const code = program(r)
		const native = createNative(code)
		const oracle = await Oracle.create(code)
		// Three transactions on the same state, some of them starved of gas.
		for (let k = 0; k < 3; k++) {
			const data = Uint8Array.from({ length: r.int(260) }, () => r.int(256))
			const gas = r.int(3) ? 5_000_000 : 1000 + r.int(60_000)
			const { difference, actual } = await compare(native, oracle, data, gas)
			if (difference)
				throw new Error(`program ${i} call ${k} gas ${gas}\ncode ${toHex(code)}\ndata ${toHex(data)}\n${difference}`)
			actual.success ? succeeded++ : failed++
		}
		const storage = await compareStorage(native, oracle)
		if (storage) throw new Error(`program ${i} ${toHex(code)}\n${storage}`)
	}
	console.log(`  ${succeeded} successful and ${failed} failed calls agreed`)
	// Both outcomes must actually occur or the comparison proves little.
	expect(succeeded).toBeGreaterThan(RUNS / 2)
	expect(failed).toBeGreaterThan(RUNS / 10)
}, 600_000)

test('random bytes never crash the compiler or disagree on validity', async () => {
	const r = random(SEED + 1)
	for (let i = 0; i < RUNS; i++) {
		const code = Uint8Array.from({ length: 1 + r.int(80) }, () =>
			r.pick([r.int(256), 0x5b, 0x56, 0x57, 0x60, 0x5f, 0x80]),
		)
		const native = createNative(code)
		const oracle = await Oracle.create(code)
		let result
		try {
			result = await compare(native, oracle, new Uint8Array(4), 100_000)
		} catch (error) {
			if (error.name === 'UnsupportedError') continue
			throw new Error(`${toHex(code)}: ${error.stack}`)
		}
		if (result.difference) throw new Error(`${toHex(code)}\n${result.difference}`)
	}
}, 600_000)
