import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { encodeFunctionData } from 'viem'
import * as poolModule from '../fixtures/Pool.sol'
import * as tokenModule from '../fixtures/Token.sol'
import { toBytes } from '../src/engine.js'
import { CODE } from '../src/layout.js'
import { nativeSolidity } from '../src/plugin.js'
import { Oracle } from './oracle.js'

const { $native, Token } = tokenModule
const A = `0x${'11'.repeat(20)}`
const B = `0x${'22'.repeat(20)}`

test('the ordinary contract export is unchanged and gains bytecode', () => {
	expect(Token.name).toBe('Token')
	expect(Token.read.balanceOf(A).functionName).toBe('balanceOf')
	expect(Token.bytecode).toStartWith('0x60')
})

test('typed calls, events, errors and senders', () => {
	const token = $native.Token.deploy({ from: A })
	token.write.mint([A, 100n])
	expect(token.write.transfer([B, 30n])).toBe(true)
	expect(token.last.logs[0]).toMatchObject({ eventName: 'Transfer', args: { from: A, to: B, amount: 30n } })
	expect([token.read.balanceOf([A]), token.read.balanceOf([B]), token.read.totalSupply()]).toEqual([70n, 30n, 100n])
	expect(() => token.write.transfer([A, 31n], { from: B })).toThrow('Insufficient(30,31)')
	expect(token.read.balanceOf([B])).toBe(30n)
})

test('bad arguments are rejected before execution', () => {
	const token = $native.Token.deploy()
	expect(() => token.write.mint([A, -1n])).toThrow('does not fit in uint256')
	expect(() => token.write.mint([A, 1n << 256n])).toThrow('does not fit in uint256')
	expect(() => token.write.mint(['0x12', 1n])).toThrow('not an address')
	expect(() => token.write.mint([A])).toThrow('takes 2 arguments')
	expect(() => token.write.mint([A, 1n], { value: 1n })).toThrow('not payable')
})

test('a property test finds the planted bug, and ethereumjs confirms the counterexample', async () => {
	const k = (pool) => pool.read.k()
	const find = (buggy) => {
		const pool = poolModule.$native.Pool.deploy({ args: [10n ** 24n, 3n * 10n ** 24n, 0n, buggy, 'x'] })
		pool.snapshot()
		let seed = 1n
		for (let i = 0; i < 20_000; i++) {
			pool.reset()
			seed = (seed * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn
			const amount = seed % 10n ** 15n
			const before = k(pool)
			pool.write.swap0For1([amount])
			if (k(pool) < before) return { amount, pool }
		}
	}
	expect(find(false)).toBeUndefined()
	const { amount, pool } = find(true)
	pool.reset()
	const code = pool.engine.bytes().slice(CODE, CODE + (poolModule.Pool.deployedBytecode.length - 2) / 2)
	const oracle = await Oracle.create(code)
	const bytes = (v) => toBytes(v.toString(16).padStart(64, '0'))
	for (const [key, value] of pool.engine.storage()) await oracle.state.putStorage(oracle.self, bytes(key), bytes(value))
	const call = async (functionName, args) =>
		BigInt(
			`0x${Buffer.from((await oracle.call(toBytes(encodeFunctionData({ abi: poolModule.Pool.abi, functionName, args })))).output).toString('hex')}`,
		)
	const before = await call('k')
	await call('swap0For1', [amount])
	expect(await call('k')).toBeLessThan(before)
})

test('a bundle built by Bun runs unchanged in Node, without solc or the compiler plugin', async () => {
	const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'port-4145-'))
	const entry = join(import.meta.dir, 'fixtures-entry.js')
	const built = await Bun.build({ entrypoints: [entry], outdir: dir, target: 'node', plugins: [nativeSolidity()] })
	expect(built.success).toBe(true)
	const run = Bun.spawnSync(['node', join(dir, 'fixtures-entry.js')])
	expect(run.stderr.toString()).toBe('')
	expect(run.stdout.toString().trim()).toBe('70 30 100')
})
