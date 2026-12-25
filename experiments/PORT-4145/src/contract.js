import { decodeErrorResult, decodeEventLog, decodeFunctionResult, encodeAbiParameters, toFunctionSelector } from 'viem'
import { Engine, toBytes, toHex } from './engine.js'
import { CALLDATA, CONTEXT, CTX } from './layout.js'

const M64 = 0xffffffffffffffffn
const M160 = (1n << 160n) - 1n
const DEFAULT_SENDER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const DEFAULT_ADDRESS = '0x5FbDB2315678afecb367f032d93F642f64180aa3'

/** Thrown when a call reverts or halts; state is already rolled back. */
export class RevertError extends Error {
	name = 'RevertError'
	constructor(message, details) {
		super(message)
		Object.assign(this, details)
	}
}

const INTEGER = /^(u?)int(\d+)$/

/** Range-checked conversion of one static argument to a 256-bit word. */
const encoder = (type) => {
	const integer = INTEGER.exec(type)
	if (integer) {
		const bits = BigInt(integer[2])
		const [min, max] = integer[1] ? [0n, (1n << bits) - 1n] : [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n]
		return (value) => {
			const v = BigInt(value)
			if (v < min || v > max) throw new RangeError(`${v} does not fit in ${type}`)
			return v
		}
	}
	if (type === 'address')
		return (value) => {
			if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value))
				throw new TypeError(`${value} is not an address`)
			return BigInt(value)
		}
	if (type === 'bool')
		return (value) => {
			if (typeof value !== 'boolean') throw new TypeError(`${value} is not a boolean`)
			return value ? 1n : 0n
		}
	if (type === 'bytes32')
		return (value) => {
			if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value))
				throw new TypeError(`${value} is not bytes32`)
			return BigInt(value)
		}
	return undefined
}

/** Static result types worth decoding without a generic ABI decoder. */
const decoder = (type) => {
	const integer = INTEGER.exec(type)
	if (integer) {
		const bits = Number(integer[2])
		const convert = integer[1] ? (v) => v : (v) => BigInt.asIntN(256, v)
		// Matches viem: integers of 48 bits or fewer are numbers.
		return bits <= 48 ? (v) => Number(convert(v)) : convert
	}
	if (type === 'bool') return (v) => v === 1n
	return undefined
}

const addressBits = (value) => BigInt(value) & M160

/** One deployed contract with a callable method per ABI function. */
export class NativeContract {
	constructor(abi, engine, options) {
		this.abi = abi
		this.engine = engine
		this.from = undefined
		this.sender(options.from ?? DEFAULT_SENDER)
		this.read = {}
		this.write = {}
		const names = new Map()
		for (const item of abi) if (item.type === 'function') names.set(item.name, (names.get(item.name) ?? 0) + 1)
		for (const item of abi) {
			if (item.type !== 'function') continue
			// Overloads are addressed by full signature.
			const name = names.get(item.name) > 1 ? `${item.name}(${item.inputs.map((i) => i.type)})` : item.name
			const constant = item.stateMutability === 'view' || item.stateMutability === 'pure'
			;(constant ? this.read : this.write)[name] = this.method(item, constant)
		}
	}

	sender(address) {
		if (address === this.from) return
		this.from = address
		const v = addressBits(address)
		this.engine.setWord(CTX + CONTEXT[0x33] * 32, v)
		this.engine.setWord(CTX + CONTEXT[0x32] * 32, v)
	}

	method(item, constant) {
		const { engine, abi } = this
		const selector = Number.parseInt(toFunctionSelector(item), 16)
		const encoders = item.inputs.map((i) => encoder(i.type))
		const direct = encoders.every(Boolean)
		const decode = item.outputs.length === 1 ? decoder(item.outputs[0].type) : undefined
		const selectorBytes = toBytes(selector.toString(16).padStart(8, '0'))

		const encode = (args) => {
			if (args.length !== encoders.length)
				throw new TypeError(`${item.name} takes ${encoders.length} arguments, got ${args.length}`)
			if (!direct) {
				const body = toBytes(encodeAbiParameters(item.inputs, args))
				const data = new Uint8Array(4 + body.length)
				data.set(selectorBytes)
				data.set(body, 4)
				return engine.input(data)
			}
			// Convert everything first: a bad argument must not leave half-written calldata.
			const words = args.map((a, i) => encoders[i](a))
			engine.bytes()
			const { view } = engine
			view.setUint32(CALLDATA, selector)
			let at = CALLDATA + 4
			for (const v of words) {
				if (v >= 0n && v <= M64) {
					view.setBigUint64(at, 0n)
					view.setBigUint64(at + 8, 0n)
					view.setBigUint64(at + 16, 0n)
				} else {
					view.setBigUint64(at, (v >> 192n) & M64)
					view.setBigUint64(at + 8, (v >> 128n) & M64)
					view.setBigUint64(at + 16, (v >> 64n) & M64)
				}
				view.setBigUint64(at + 24, v & M64)
				at += 32
			}
			return at - CALLDATA
		}

		const result = () => {
			if (!item.outputs.length) return undefined
			if (decode && engine.wasm.retLen.value === 32) {
				engine.bytes()
				const { view } = engine
				const at = engine.wasm.retPtr.value
				const high = (view.getBigUint64(at) << 64n) | view.getBigUint64(at + 8)
				const low = (view.getBigUint64(at + 16) << 64n) | view.getBigUint64(at + 24)
				return decode(high ? (high << 128n) | low : low)
			}
			return decodeFunctionResult({ abi: [item], functionName: item.name, data: toHex(engine.output()) })
		}

		return (args = [], options) => {
			this.sender(options?.from ?? this.from)
			if (options?.value) {
				if (constant || item.stateMutability !== 'payable') throw new TypeError(`${item.name} is not payable`)
				engine.context({ value: options.value })
			}
			let success
			try {
				success = engine.execute(encode(args), options?.gas)
			} finally {
				if (options?.value) engine.context({ value: 0n })
			}
			if (!success) throw this.failure(item.name, abi)
			return result()
		}
	}

	failure(name, abi) {
		const { engine } = this
		const data = toHex(engine.output())
		const details = { data, gasUsed: engine.gasUsed }
		if (engine.halted) return new RevertError(`${name} ran out of gas or hit an invalid instruction`, details)
		try {
			const { errorName, args } = decodeErrorResult({ abi, data })
			return new RevertError(`${name} reverted: ${errorName}(${args ?? ''})`, { ...details, errorName, args })
		} catch {
			return new RevertError(`${name} reverted with ${data}`, details)
		}
	}

	/** Gas and decoded events of the most recent call. */
	get last() {
		const { engine, abi } = this
		return {
			gasUsed: engine.gasUsed,
			gasRefund: engine.gasRefund,
			logs: engine.logs.map((l) => {
				const raw = { topics: l.topics.map((t) => toHex(t)), data: toHex(l.data) }
				try {
					return decodeEventLog({ abi, ...raw })
				} catch {
					return raw
				}
			}),
		}
	}

	/** Remembers the current state for `reset`. */
	snapshot() {
		this.engine.snapshot()
	}
	/** Returns to the last snapshot in time proportional to the slots written since. */
	reset() {
		this.engine.reset()
	}
}

/**
 * @param {{ abi: any[], bytecode: `0x${string}`, deployedBytecode: `0x${string}`, wasm?: string }} artifact
 */
export const native = ({ abi, bytecode, deployedBytecode, wasm }) => ({
	deploy({ args = [], from = DEFAULT_SENDER, address = DEFAULT_ADDRESS, block = {}, gas } = {}) {
		const inputs = abi.find((i) => i.type === 'constructor')?.inputs ?? []
		if (args.length !== inputs.length)
			throw new TypeError(`constructor takes ${inputs.length} arguments, got ${args.length}`)
		const context = { address, caller: from, origin: from, chainId: 31337, number: 1, timestamp: 1, ...block }
		const creation = new Engine(toBytes(bytecode + encodeAbiParameters(inputs, args).slice(2)))
		creation.context(context)
		const created = creation.call(new Uint8Array(), gas)
		if (!created.success) throw new RevertError('constructor reverted', { data: toHex(created.output) })
		// Immutables are written into the code at deployment; only unchanged code can use the bundled module.
		const same = toHex(created.output) === deployedBytecode.toLowerCase()
		const engine = new Engine(
			created.output,
			same && wasm ? { wasm: Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0)) } : undefined,
		)
		engine.context(context)
		engine.load(creation.storage())
		return new NativeContract(abi, engine, { from })
	},
})
