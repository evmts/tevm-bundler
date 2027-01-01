// bun bench/bench.js [--tevm bench/tevm-client] [--revm path/to/librevm_bench.so] [--rounds 5]
// The tevm client lives in its own directory because it needs an older dependency set.
import { dlopen, ptr } from 'bun:ffi'
import { createHash } from 'node:crypto'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { Common, Hardfork, Mainnet } from '@ethereumjs/common'
import { createEVM } from '@ethereumjs/evm'
import { SimpleStateManager } from '@ethereumjs/statemanager'
import { createAccount, createAddressFromString } from '@ethereumjs/util'
import { decodeFunctionResult, encodeFunctionData } from 'viem'
import { compileEvm } from '../src/compile.js'
import { NativeContract } from '../src/contract.js'
import { toBytes, toHex } from '../src/engine.js'
import { artifacts, CALLER, createNative, random, SELF } from '../test/oracle.js'

const option = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`)
	return i < 0 ? fallback : process.argv[i + 1]
}
const ROUNDS = Number(option('rounds', 5))
const revmPath = option('revm')
const tevmPath = option('tevm')
const createMemoryClient =
	tevmPath && (await import(resolve(tevmPath, 'node_modules/tevm/index.js'))).createMemoryClient

/** Every engine: raw(data) -> [success, output bytes]; may be async. */
const engines = {
	...(tevmPath && {
		async 'tevm client (today)'(code) {
			const client = createMemoryClient({ miningConfig: { type: 'auto' }, loggingLevel: 'fatal' })
			await client.tevmSetAccount({ address: SELF, deployedBytecode: toHex(code) })
			await client.tevmSetAccount({ address: CALLER, balance: 10n ** 30n })
			return async (data, persist) => {
				const r = await client.tevmCall({
					to: SELF,
					from: CALLER,
					data: toHex(data),
					addToBlockchain: persist,
					throwOnFail: false,
				})
				return [!r.errors?.length, toBytes(r.rawData)]
			}
		},
	}),
	async 'ethereumjs direct'(code) {
		const common = new Common({ chain: Mainnet, hardfork: Hardfork.Osaka })
		const state = new SimpleStateManager({ common })
		const evm = await createEVM({ common, stateManager: state })
		const to = createAddressFromString(SELF)
		const caller = createAddressFromString(CALLER)
		await state.putAccount(to, createAccount({ nonce: 1n }))
		await state.putAccount(caller, createAccount({ balance: 10n ** 30n }))
		await state.putCode(to, code)
		return async (data) => {
			await evm.journal.cleanup()
			state.originalStorageCache.clear()
			const { execResult } = await evm.runCall({ to, caller, data, gasLimit: 30_000_000n })
			return [!execResult.exceptionError, execResult.returnValue]
		}
	},
	...(revmPath && {
		async 'revm via bun:ffi'(code) {
			const { symbols } = dlopen(revmPath, {
				host_new: { args: ['ptr', 'usize'], returns: 'ptr' },
				host_call: { args: ['ptr', 'ptr', 'usize', 'ptr'], returns: 'i32' },
			})
			const host = symbols.host_new(ptr(code), code.length)
			const out = new Uint8Array(1 << 16)
			const outPointer = ptr(out)
			return (data) => {
				const n = symbols.host_call(host, ptr(data), data.length, outPointer)
				return n >= 0 ? [true, out.slice(0, n)] : [false, out.slice(0, -1 - n)]
			}
		},
	}),
	async 'native (candidate)'(code) {
		const engine = createNative(code)
		return (data) => [engine.execute(engine.input(data)), engine.output()]
	},
}

const workloads = {
	token: {
		file: 'Token',
		note: 'stateful mint/transfer/balanceOf, 12 accounts, some reverts',
		n: 3000,
		op(r) {
			const user = () => `0x${(r.int(12) + 1).toString(16).padStart(40, '0')}`
			return r.pick([
				['mint', [r.int(3) ? CALLER : user(), BigInt(r.int(1000))]],
				['transfer', [user(), BigInt(r.int(600))]],
				['transfer', [user(), BigInt(r.int(600))]],
				['balanceOf', [user()]],
			])
		},
	},
	'token-cold': {
		file: 'Token',
		note: 'adverse: every mint goes to a new address, so no digest is ever reused',
		n: 3000,
		op: (r) => [
			'mint',
			[
				`0x${BigInt.asUintN(160, r.word() ^ (BigInt(r.int(2 ** 31)) << 100n))
					.toString(16)
					.padStart(40, '0')}`,
				1n,
			],
		],
	},
	arith: {
		file: 'Kitchen',
		note: 'adverse: addmod, mulmod, exp and variable shifts, partly BigInt in the candidate',
		n: 2000,
		op: (r) => ['arith', [r.word(), r.word(), r.word()]],
	},
	loop: { file: 'Kitchen', note: 'sum(2000): checked arithmetic loop', n: 60, op: () => ['sum', [2000n]] },
	recursion: {
		file: 'Kitchen',
		note: 'fib(15): internal calls through dynamic jumps',
		n: 60,
		op: () => ['fib', [15n]],
	},
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]
const us = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(2)).padStart(9)
const PREFIX = 60

const results = { bun: Bun.version, cpu: cpus()[0].model, cores: cpus().length, rounds: ROUNDS, workloads: {} }
console.log(`bun ${Bun.version}, ${results.cpu} x${results.cores}, ${ROUNDS} rounds, microseconds per call`)
for (const [name, w] of Object.entries(workloads)) {
	const artifact = (await artifacts(`${w.file}.sol`))[w.file]
	const code = toBytes(artifact.evm.deployedBytecode.object)
	const r = random(7)
	const persists = []
	const inputs = Array.from({ length: w.n }, () => {
		const [functionName, args] = w.op(r)
		const item = artifact.abi.find((i) => i.name === functionName)
		persists.push(item.stateMutability === 'nonpayable')
		return toBytes(encodeFunctionData({ abi: artifact.abi, functionName, args }))
	})
	console.log(`\n${name}: ${w.note} (${w.n} calls)`)
	const digests = new Map()
	const rows = {}
	const samples = Object.fromEntries(Object.keys(engines).map((k) => [k, []]))
	for (let round = 0; round < ROUNDS; round++) {
		// Rotate the order so no engine always runs first.
		const order = Object.keys(engines)
		for (let i = 0; i < round % order.length; i++) order.push(order.shift())
		for (const engine of order) {
			// The client is slow enough that a prefix of the same sequence is sampled.
			const list = engine.startsWith('tevm') ? inputs.slice(0, PREFIX) : inputs
			const run = await engines[engine](code)
			const outputs = new Array(list.length)
			const started = performance.now()
			for (let i = 0; i < list.length; i++) {
				const out = run(list[i], persists[i])
				outputs[i] = out instanceof Promise ? await out : out
			}
			samples[engine].push(((performance.now() - started) * 1000) / list.length)
			const digest = (part) => {
				const h = createHash('sha256')
				for (const [ok, bytes] of part)
					h.update(ok ? '1' : '0')
						.update(bytes)
						.update('|')
				return h.digest('hex')
			}
			for (const [size, part] of [
				[PREFIX, outputs.slice(0, PREFIX)],
				[list.length, outputs],
			]) {
				const d = digest(part)
				if ((digests.get(size) ?? d) !== d) throw new Error(`${engine} disagrees on ${name}`)
				digests.set(size, d)
			}
		}
	}
	for (const [engine, s] of Object.entries(samples)) {
		rows[engine] = { first: s[0], median: median(s), min: Math.min(...s), max: Math.max(...s) }
	}
	const mine = rows['native (candidate)'].median
	for (const [engine, x] of Object.entries(rows))
		console.log(
			`  ${engine.padEnd(22)} median ${us(x.median)}  range ${us(x.min)} -${us(x.max)}  ${(x.median / mine).toFixed(1).padStart(8)}x candidate`,
		)
	results.workloads[name] = rows
}

// What one import costs, and the full typed path including ABI work.
console.log('\ncompile cost per contract (after solc)')
results.compile = {}
for (const name of ['Token', 'Pool', 'Kitchen']) {
	const { evm, abi } = (await artifacts(`${name}.sol`))[name]
	const code = toBytes(evm.deployedBytecode.object)
	const times = []
	let out
	for (let i = 0; i < 7; i++) {
		const t = performance.now()
		out = compileEvm(code)
		times.push(performance.now() - t)
	}
	const row = {
		evmBytes: code.length,
		wasmBytes: out.wasm.length,
		gzip: Bun.gzipSync(out.wasm).length,
		traces: out.traces,
		first: times[0],
		median: median(times),
	}
	results.compile[name] = row
	console.log(
		`  ${name.padEnd(8)} evm ${row.evmBytes} B -> wasm ${row.wasmBytes} B (${row.gzip} gzip), ${row.traces} traces, median ${row.median.toFixed(1)} ms`,
	)
	if (name !== 'Token') continue
	const token = new NativeContract(abi, createNative(code), {})
	const direct = await engines['ethereumjs direct'](code)
	const a = `0x${'11'.repeat(20)}`
	const typed = async (n, f) => {
		const s = []
		for (let i = 0; i < ROUNDS; i++) {
			const t = performance.now()
			for (let k = 0; k < n; k++) await f()
			s.push(((performance.now() - t) * 1000) / n)
		}
		return median(s)
	}
	const viaViem = async () => {
		const [, output] = await direct(toBytes(encodeFunctionData({ abi, functionName: 'balanceOf', args: [a] })))
		return decodeFunctionResult({ abi, functionName: 'balanceOf', data: toHex(output) })
	}
	results.typed = {
		native: await typed(20_000, () => token.read.balanceOf([a])),
		ethereumjs: await typed(2000, viaViem),
	}
}
console.log(
	`\ntyped balanceOf including ABI encode and decode: candidate ${results.typed.native.toFixed(2)} us, ethereumjs + viem ${results.typed.ethereumjs.toFixed(2)} us`,
)
if (option('json')) await Bun.write(option('json'), `${JSON.stringify(results, undefined, '\t')}\n`)
process.exit(0)
