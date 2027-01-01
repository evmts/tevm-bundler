// bun --preload ./preload.js demo.js
import { $native } from './fixtures/Pool.sol'

const E18 = 10n ** 18n
const args = (buggy) => [1_000_000n * E18, 3_000_000n * E18, 0n, buggy, 'demo']

/** The product of reserves must never fall. Looks for a counterexample. */
const search = (buggy, cases) => {
	const pool = $native.Pool.deploy({ args: args(buggy) })
	pool.snapshot()
	let seed = 1n
	const started = performance.now()
	for (let i = 1; i <= cases; i++) {
		pool.reset()
		const trail = []
		for (let step = 0; step < 4; step++) {
			seed = (seed * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn
			const amount = seed % (E18 / 1000n)
			trail.push(amount)
			const before = pool.read.k()
			pool.write.swap0For1([amount])
			if (pool.read.k() < before) {
				const ms = performance.now() - started
				return `counterexample in case ${i} after ${ms.toFixed(1)} ms: swaps ${trail.join(', ')}`
			}
		}
	}
	const ms = performance.now() - started
	return `${cases} cases held (${cases * 12} contract calls in ${ms.toFixed(0)} ms)`
}

console.log('correct pool:', search(false, 50_000))
console.log('buggy pool:  ', search(true, 50_000))
