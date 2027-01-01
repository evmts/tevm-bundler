import { beforeAll, describe, expect, test } from 'bun:test'
import { encodeAbiParameters, encodeFunctionData } from 'viem'
import { toBytes, toHex } from '../src/engine.js'
import { artifacts, CALLER, compare, compareStorage, createNative, Oracle, random } from './oracle.js'

const RUNS = Number(process.env.FUZZ_RUNS ?? 400)
const contracts = {}
beforeAll(async () => {
	for (const name of ['Token', 'Kitchen', 'Pool']) contracts[name] = (await artifacts(`${name}.sol`))[name]
})
const setup = async (name) => {
	const { abi, evm } = contracts[name]
	const code = toBytes(evm.deployedBytecode.object)
	const native = createNative(code)
	const oracle = await Oracle.create(code)
	const check = async (functionName, args, gas) => {
		const data = toBytes(encodeFunctionData({ abi, functionName, args }))
		const { difference, actual, expected } = await compare(native, oracle, data, gas)
		if (difference) throw new Error(`${functionName}(${args}) gas ${gas}\n${difference}`)
		return { ...actual, error: expected.error }
	}
	return { native, oracle, check }
}

describe('solc output matches ethereumjs on result, gas, refund, logs and storage', () => {
	test('token: random stateful sequence', async () => {
		const { native, oracle, check } = await setup('Token')
		const r = random(1)
		const users = [CALLER, ...Array.from({ length: 5 }, (_, i) => `0x${String(i + 1).repeat(40)}`)]
		let reverts = 0
		for (let i = 0; i < RUNS * 3; i++) {
			const amount = r.int(3) ? BigInt(r.int(1000)) : r.word()
			const [a, b] = [r.pick(users), r.pick(users)]
			const [name, args] = r.pick([
				['mint', [a, amount]],
				['approve', [CALLER, amount]],
				['transfer', [b, amount]],
				['transferFrom', [CALLER, b, amount]],
				['balanceOf', [a]],
				['totalSupply', []],
			])
			if (!(await check(name, args)).success) reverts++
		}
		expect(reverts).toBeGreaterThan(20)
		expect(reverts).toBeLessThan(RUNS * 3)
		expect(await compareStorage(native, oracle)).toBeUndefined()
	}, 120_000)

	test('kitchen: arithmetic edge cases', async () => {
		const { check } = await setup('Kitchen')
		const r = random(2)
		for (let i = 0; i < RUNS; i++) {
			const [a, b, m] = [r.word(), r.word(), r.word()]
			await check('arith', [a, b, m])
			await check('signed', [BigInt.asIntN(256, a), BigInt.asIntN(256, b)])
			await check('checked', [a >> 130n, b >> 130n])
		}
	}, 120_000)

	test('kitchen: dynamic data, arrays, loops, recursion, transient storage', async () => {
		const { native, oracle, check } = await setup('Kitchen')
		const r = random(3)
		for (let i = 0; i < RUNS / 4; i++) {
			const data = `0x${Array.from({ length: r.int(150) }, () => r.int(256).toString(16).padStart(2, '0')).join('')}`
			const id = toHex((await check('put', [data])).output)
			expect((await check('get', [id])).success).toBe(true)
			await check('reverse', ['x'.repeat(r.int(80)) + i])
			await check('push', [r.word()])
			if (r.int(2)) await check('pop', [])
			await check('toggle', [BigInt(r.int(2)), BigInt(r.int(2)), BigInt(r.int(2))])
			await check('sum', [BigInt(r.int(200))])
			await check('fib', [BigInt(r.int(12))])
			await check('transientRoundTrip', [`0x${'ab'.repeat(32)}`])
			await check('env', [])
			await check('list', [BigInt(r.int(20))])
		}
		expect(await compareStorage(native, oracle)).toBeUndefined()
	}, 120_000)

	test('failures: revert, panic, invalid opcode, stack overflow, and gas exhaustion leave no trace', async () => {
		const { native, oracle, check } = await setup('Kitchen')
		await check('push', [1n])
		expect((await check('writeThenRevert', [9n])).success).toBe(false)
		expect((await check('boom', [])).gasUsed).toBe(30_000_000)
		expect((await check('burn', [], 500_000)).success).toBe(false)
		await check('pop', [])
		expect((await check('pop', [])).success).toBe(false) // empty array panic
		await check('fib', [2000n], 900_000_000) // deep recursion overflows the EVM stack
		// Every gas limit around the true cost of a storage write.
		const exact = (await check('toggle', [1n, 0n, 1n])).gasUsed
		for (let gas = 21; gas < exact + 60; gas += gas > exact - 60 ? 1 : 97) await check('toggle', [0n, 1n, 0n], gas)
		expect(await compareStorage(native, oracle)).toBeUndefined()
	}, 120_000)
})

test('constructor, immutables and packed storage match an independent deployment', async () => {
	const { abi, evm } = contracts.Pool
	const inputs = abi.find((i) => i.type === 'constructor').inputs
	for (const name of ['short', 'a label long enough to need its own storage slots, twice over']) {
		const init = toBytes(
			evm.bytecode.object + encodeAbiParameters(inputs, [10n ** 20n, 3n * 10n ** 20n, 30n, true, name]).slice(2),
		)
		const creation = createNative(init)
		const made = creation.call(new Uint8Array())
		expect(made.success).toBe(true)
		const oracle = await Oracle.create(init)
		const expected = await oracle.call(new Uint8Array())
		expect(toHex(made.output)).toBe(toHex(expected.output))
		expect(await compareStorage(creation, oracle)).toBeUndefined()

		// Continue on the deployed code with the constructor's storage in both engines.
		const native = createNative(made.output)
		native.load(creation.storage())
		await oracle.state.putCode(oracle.self, made.output)
		const r = random(4)
		for (let i = 0; i < RUNS / 2; i++) {
			const swap = toBytes(encodeFunctionData({ abi, functionName: 'swap0For1', args: [r.word() & (2n ** 70n - 1n)] }))
			expect((await compare(native, oracle, swap)).difference).toBeUndefined()
			for (const functionName of ['k', 'label', 'feeBps', 'swaps'])
				expect(
					(await compare(native, oracle, toBytes(encodeFunctionData({ abi, functionName })))).difference,
				).toBeUndefined()
		}
		expect(await compareStorage(native, oracle)).toBeUndefined()
	}
}, 120_000)

test('cross-contract calls are refused with state rolled back, never guessed', async () => {
	const { abi, evm } = contracts.Kitchen
	const native = createNative(toBytes(evm.deployedBytecode.object))
	const data = toBytes(encodeFunctionData({ abi, functionName: 'callOut', args: [CALLER] }))
	expect(() => native.call(data)).toThrow('opcode 0xf1 is not implemented')
	expect(native.storage()).toEqual([])
	// The instance stays usable.
	expect(native.call(toBytes(encodeFunctionData({ abi, functionName: 'fib', args: [5n] }))).success).toBe(true)
})

test('snapshot and reset restore exact state, including slots first written afterwards', async () => {
	const { abi, evm } = contracts.Token
	const native = createNative(toBytes(evm.deployedBytecode.object))
	const mint = (to, n) =>
		native.call(
			toBytes(encodeFunctionData({ abi, functionName: 'mint', args: [`0x${to.toString(16).padStart(40, '0')}`, n] })),
		)
	mint(1, 5n)
	const before = native.storage()
	native.snapshot()
	// Far more distinct slots than the table could hold if reset leaked them.
	for (let round = 0; round < 100; round++) {
		for (let i = 0; i < 500; i++) expect(mint(round * 500 + i + 2, 7n).success).toBe(true)
		mint(1, 1n)
		native.reset()
		expect(native.storage()).toEqual(before)
	}
})
