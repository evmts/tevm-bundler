import { keccak_256 } from '@noble/hashes/sha3.js'
import { compileEvm } from './compile.js'
import {
	CALLDATA,
	CONTEXT,
	CTX,
	MAX_CALLDATA,
	SCRATCH,
	SLOT_COUNT,
	SLOT_SIZE,
	SLOTS,
	STATUS,
	TOPICS,
} from './layout.js'

const M256 = (1n << 256n) - 1n
const M64 = 0xffffffffffffffffn
const signed = (v) => BigInt.asIntN(256, v)
const DEFAULT_GAS = 30_000_000

export const toBytes = (hex) => {
	const s = hex.startsWith('0x') ? hex.slice(2) : hex
	if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('expected an even-length hex string')
	const out = new Uint8Array(s.length / 2)
	for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.substr(i * 2, 2), 16)
	return out
}
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))
export const toHex = (bytes) => {
	let s = '0x'
	for (const b of bytes) s += HEX[b]
	return s
}

/** Thrown when the contract reaches something this engine does not implement. State is rolled back first. */
export class UnsupportedError extends Error {
	name = 'UnsupportedError'
}

/** Rare arithmetic goes through BigInt; operands are [top, second, third] of the stack. */
const HOST_OPS = {
	5: (a, b) => (b ? signed(a) / signed(b) : 0n),
	7: (a, b) => (b ? signed(a) % signed(b) : 0n),
	8: (a, b, m) => (m ? (a + b) % m : 0n),
	9: (a, b, m) => (m ? (a * b) % m : 0n),
	10: (a, b) => {
		let result = 1n
		let base = a
		for (let e = b; e; e >>= 1n) {
			if (e & 1n) result = (result * base) & M256
			base = (base * base) & M256
		}
		return result
	},
	11: (a, b) => (a < 31n ? BigInt.asIntN(Number(a) * 8 + 8, b) : b),
	26: (a, b) => (a < 32n ? (b >> (248n - a * 8n)) & 0xffn : 0n),
	29: (a, b) => signed(b) >> (a < 256n ? a : 255n),
	30: (a) => BigInt(a ? 256 - a.toString(2).length : 256),
}

const CONTEXT_INDEX = {
	address: CONTEXT[0x30],
	origin: CONTEXT[0x32],
	caller: CONTEXT[0x33],
	value: CONTEXT[0x34],
	gasPrice: CONTEXT[0x3a],
	coinbase: CONTEXT[0x41],
	timestamp: CONTEXT[0x42],
	number: CONTEXT[0x43],
	prevRandao: CONTEXT[0x44],
	gasLimit: CONTEXT[0x45],
	chainId: CONTEXT[0x46],
	selfBalance: CONTEXT[0x47],
	baseFee: CONTEXT[0x48],
	blobBaseFee: CONTEXT[0x4a],
}

const modules = new Map()

/** One contract instance: compiled code plus its own storage, snapshots and logs. */
export class Engine {
	/**
	 * @param {Uint8Array} code EVM bytecode
	 * @param {{ wasm?: Uint8Array }} [aot] module produced at bundle time for exactly this bytecode
	 */
	constructor(code, aot) {
		const key = toHex(code)
		let module = modules.get(key)
		if (!module) {
			module = new WebAssembly.Module(aot?.wasm ?? compileEvm(code).wasm)
			modules.set(key, module)
		}
		this.logs = []
		const instance = new WebAssembly.Instance(module, {
			env: {
				keccak: (at, size) => {
					const bytes = this.bytes()
					bytes.set(keccak_256(bytes.subarray(at, at + size)), SCRATCH + 96)
				},
				log: (at, size, n) => {
					const bytes = this.bytes()
					this.logs.push({
						topics: Array.from({ length: n }, (_, i) => bytes.slice(TOPICS + i * 32, TOPICS + i * 32 + 32)),
						data: bytes.slice(at, at + size),
					})
				},
				host: (op) => {
					this.setWord(
						SCRATCH + 96,
						HOST_OPS[op](this.word(SCRATCH), this.word(SCRATCH + 32), this.word(SCRATCH + 64)) & M256,
					)
				},
			},
		})
		this.wasm = instance.exports
		this.view = undefined
		this.padded = 0
	}

	bytes() {
		// Growing memory detaches the old buffer.
		if (this.view?.buffer !== this.wasm.memory.buffer) {
			this.view = new DataView(this.wasm.memory.buffer)
			this.u8 = new Uint8Array(this.wasm.memory.buffer)
		}
		return this.u8
	}

	word(at) {
		this.bytes()
		let v = 0n
		for (let i = 24; i >= 0; i -= 8) v = (v << 64n) | this.view.getBigUint64(at + i, true)
		return v
	}

	setWord(at, value) {
		this.bytes()
		for (let i = 0; i < 32; i += 8) this.view.setBigUint64(at + i, (value >> BigInt(i * 8)) & M64, true)
	}

	/** Sets block and message context; values persist between calls. */
	context(values) {
		for (const name in values) {
			const index = CONTEXT_INDEX[name]
			if (index === undefined) throw new Error(`unknown context field ${name}`)
			this.setWord(CTX + index * 32, BigInt(values[name]))
		}
	}

	/** Writes calldata given as bytes. */
	input(data) {
		if (data.length > MAX_CALLDATA) throw new Error('calldata is too large')
		const bytes = this.bytes()
		bytes.set(data, CALLDATA)
		return data.length
	}

	/**
	 * Executes calldata already placed at CALLDATA.
	 * @returns {boolean} whether the call succeeded; read `output()`, `gasUsed`, `logs`
	 */
	execute(size, gas = DEFAULT_GAS) {
		if (!(gas > 0 && gas < 2 ** 31)) throw new Error('gas must be between 1 and 2^31 - 1')
		// Reads past the end of calldata must see zeros.
		this.bytes().fill(0, CALLDATA + size, CALLDATA + size + 32)
		this.logs = []
		const { wasm } = this
		let status
		try {
			status = wasm.run(size, gas)
		} catch (error) {
			const code = wasm.status.value
			if (!code) throw error
			wasm.rollback()
			this.logs = []
			if (code !== STATUS.HALT) throw unsupported(code, wasm.detail.value)
			this.gasUsed = gas
			this.halted = true
			wasm.retLen.value = 0
			return false
		}
		this.halted = false
		this.gasUsed = gas - Number(wasm.gas.value)
		if (status !== 1) this.logs = []
		return status === 1
	}

	get gasRefund() {
		return this.halted ? 0 : Number(this.wasm.refund.value)
	}

	output() {
		const at = this.wasm.retPtr.value
		return this.bytes().slice(at, at + this.wasm.retLen.value)
	}

	call(data, gas) {
		const success = this.execute(this.input(data), gas)
		return {
			success,
			output: this.output(),
			gasUsed: this.gasUsed,
			gasRefund: success ? this.gasRefund : 0,
			logs: this.logs,
		}
	}

	snapshot() {
		this.wasm.snapshot()
	}

	reset() {
		this.wasm.reset()
	}

	/** Non-zero storage as [key, value] pairs. */
	storage() {
		const out = []
		this.bytes()
		for (let i = 0; i < SLOT_COUNT; i++) {
			const at = SLOTS + i * SLOT_SIZE
			if (this.view.getInt32(at + 136, true) !== 1) continue
			const value = this.word(at + 32)
			if (value) out.push([this.word(at), value])
		}
		return out.sort((a, b) => (a[0] < b[0] ? -1 : 1))
	}

	/** Seeds storage from another instance, as after a constructor. */
	load(entries) {
		const { wasm } = this
		for (const [key, value] of entries) {
			const limbs = (v) => [0n, 64n, 128n, 192n].map((s) => BigInt.asIntN(64, v >> s))
			wasm.poke(...limbs(key), ...limbs(value))
		}
	}
}

const unsupported = (code, detail) => {
	if (code === STATUS.UNSUPPORTED)
		return new UnsupportedError(`opcode 0x${detail.toString(16)} is not implemented by the native engine`)
	if (code === STATUS.CAPACITY)
		return new UnsupportedError(detail === 2 ? 'storage table is full' : 'could not grow memory')
	return new UnsupportedError('jump to a target the compiler did not discover')
}
