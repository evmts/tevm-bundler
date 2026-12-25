import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'
import { MerkleStateManager } from '@ethereumjs/statemanager'
import { createAccount, createAddressFromString, hexToBytes } from '@ethereumjs/util'
import { bunFileAccesObject } from '../../../packages/bun/dist/index.js'
import solc from '../../../packages/bun/node_modules/solc/index.js'
import { resolveArtifacts } from '../../../packages/compiler/dist/index.js'
import { Engine, toHex } from '../src/engine.js'

export const SELF = `0x${'5e1f'.repeat(10)}`
export const CALLER = `0x${'ca11'.repeat(10)}`
export const BLOCK = { timestamp: 1_800_000_000n, number: 23_000_000n, chainId: 1n, baseFee: 7n, gasLimit: 36_000_000n }

/** Real solc output through the production compiler package, with bytecode. */
export const artifacts = async (file) => {
	const path = new URL(`../fixtures/${file}`, import.meta.url).pathname
	const quiet = { ...console, warn() {}, error() {} }
	const config = { remappings: {}, libs: [], cacheDir: '.tevm', jsonAsConst: [], debug: false, foundryProject: false }
	const result = await resolveArtifacts(path, process.cwd(), quiet, config, false, true, bunFileAccesObject, solc)
	return result.artifacts
}

/** ethereumjs: an independent implementation of the same call. */
export class Oracle {
	static async create(code) {
		const o = new Oracle()
		const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
		o.state = new MerkleStateManager({ common })
		o.evm = await createEVM({ common, stateManager: o.state })
		o.self = createAddressFromString(SELF)
		o.caller = createAddressFromString(CALLER)
		await o.state.putAccount(o.self, createAccount({ nonce: 1n }))
		await o.state.putAccount(o.caller, createAccount({ balance: 10n ** 30n }))
		await o.state.putCode(o.self, code)
		o.block = {
			header: {
				number: BLOCK.number,
				timestamp: BLOCK.timestamp,
				gasLimit: BLOCK.gasLimit,
				baseFeePerGas: BLOCK.baseFee,
				coinbase: createAddressFromString(`0x${'00'.repeat(20)}`),
				difficulty: 0n,
				prevRandao: new Uint8Array(32),
				getBlobGasPrice: () => 1n,
			},
		}
		return o
	}
	async call(data, gas = 30_000_000) {
		// Each call is its own transaction: reset warm slots, original values and transient
		// storage, which a bare `runCall` leaves to its caller.
		await this.evm.journal.cleanup()
		this.evm.transientStorage.clear()
		this.state.originalStorageCache.clear()
		const r = await this.evm.runCall({
			to: this.self,
			caller: this.caller,
			origin: this.caller,
			data,
			gasLimit: BigInt(gas),
			block: this.block,
		})
		const x = r.execResult
		const success = !x.exceptionError
		return {
			success,
			error: x.exceptionError?.error,
			output: x.returnValue,
			gasUsed: Number(x.executionGasUsed),
			gasRefund: success ? Number(x.gasRefund ?? 0n) : 0,
			logs: success ? (x.logs ?? []).map(([, topics, body]) => ({ topics, data: body })) : [],
		}
	}
	async slot(key) {
		const v = await this.state.getStorage(this.self, hexToBytes(`0x${key.toString(16).padStart(64, '0')}`))
		return v.length ? BigInt(toHex(v)) : 0n
	}
}

export const createNative = (code, aot) => {
	const engine = new Engine(code, aot)
	engine.context({ address: SELF, caller: CALLER, origin: CALLER, ...BLOCK, blobBaseFee: 1n })
	return engine
}

const flat = (r) =>
	JSON.stringify({
		success: r.success,
		output: toHex(r.output),
		gasUsed: r.gasUsed,
		gasRefund: r.gasRefund,
		logs: r.logs.map((l) => [l.topics.map((t) => toHex(t)), toHex(l.data)]),
	})

/** Runs both engines on one call and returns a description of any difference. */
export const compare = async (native, oracle, data, gas) => {
	const expected = await oracle.call(data, gas)
	const actual = native.call(data, gas)
	const a = flat(actual)
	const b = flat(expected)
	return { difference: a === b ? undefined : `native ${a}\noracle ${b} (${expected.error})`, actual, expected }
}

export const compareStorage = async (native, oracle) => {
	for (const [key, value] of native.storage()) {
		const expected = await oracle.slot(key)
		if (expected !== value) return `slot ${key}: native ${value}, oracle ${expected}`
	}
	// The other direction: every slot the oracle holds must exist natively.
	const dump = await oracle.state.dumpStorage(oracle.self)
	const count = Object.values(dump).filter((v) => !/^(0x)?(80)?0*$/.test(v)).length
	return count === native.storage().length
		? undefined
		: `oracle holds ${count} slots, native ${native.storage().length}`
}

/** mulberry32: small seeded generator so every failure is reproducible. */
export const random = (seed) => {
	let s = seed >>> 0
	const next = () => {
		s = (s + 0x6d2b79f5) >>> 0
		let t = Math.imul(s ^ (s >>> 15), s | 1)
		t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const int = (n) => Math.floor(next() * n)
	const EDGE = [0n, 1n, 2n, 31n, 32n, 255n, 256n, 2n ** 32n, 2n ** 64n - 1n, 2n ** 64n, 2n ** 128n - 1n, 2n ** 255n]
	const word = () => {
		const kind = int(4)
		if (kind === 0) return EDGE[int(EDGE.length)]
		let v = 0n
		for (let i = 0; i < 8; i++) v = (v << 32n) | BigInt(Math.floor(next() * 4294967296))
		if (kind === 1) return BigInt.asUintN(256, -(v >> BigInt(int(256))))
		return v >> BigInt(int(256))
	}
	return { next, int, word, pick: (list) => list[int(list.length)] }
}
