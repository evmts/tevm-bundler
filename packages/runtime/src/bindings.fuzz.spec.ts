import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import { expect, it } from 'vitest'
import { generateRuntime } from './index.js'
import { planContractBindings } from './planContractBindings.js'

const seed = Number(process.env['FUZZ_SEED'] ?? 0x314159)
const runs = Number(process.env['FUZZ_RUNS'] ?? 100)
function samples(check: (names: string[], depth: number) => void) {
	if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(runs) || runs < 1) throw new Error('invalid fuzz options')
	let state = seed >>> 0
	const pick = (limit: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * limit)
	}
	for (let i = 0; i < runs; i++) {
		const word = ['class', 'await', 'Contract', 'createContract', 'default'][pick(5)] as string
		const depth = 1 + pick(10)
		const names = new Set(['_dirname', word, 'tevm_' + word, 'Coin' + i])
		for (let n = 1; n <= depth; n++) {
			const prefix = '_'.repeat(n)
			names.add(prefix + 'tevm_' + word)
			names.add(prefix + 'Coin' + i)
			if (pick(2)) names.add(prefix + 'abi' + word)
			if (pick(2)) names.add(prefix + 'name' + word)
		}
		if (pick(2)) names.add('artifacts')
		try {
			check([...names], depth)
		} catch (cause) {
			throw new Error('FUZZ_SEED=' + seed + ' run=' + i, { cause })
		}
	}
}
it('no contract or helper reuses a local across runtime and declaration planning modes', () => {
	samples((names) => {
		for (const prefixes of [['_'], ['_abi', '_name']]) {
			const { contracts } = planContractBindings(names, prefixes)
			const identifiers = contracts.flatMap((c) => [c.binding, ...Object.values(c.locals)])
			const occupied = ['Contract', 'createContract', '__filename', '__dirname', ...identifiers]
			expect(new Set(occupied).size).toBe(occupied.length)
		}
	})
})
it('the alias consumes exactly the first unclaimed candidate after a generated ladder', () => {
	samples((names, depth) => {
		const alias = planContractBindings(names, ['_']).contracts.find((c) => c.aliased)
		expect(alias?.binding).toBe('_'.repeat(depth + 1) + 'tevm_' + alias?.name)
	})
})
it('changing helper families never affects public bindings', () => {
	samples((names) => {
		const bindings = (prefixes: string[]) =>
			planContractBindings(names, prefixes).contracts.map((c) => [c.name, c.binding, c.aliased])
		expect(bindings(['_'])).toEqual(bindings(['_name', '_abi']))
		expect(bindings([])).toEqual(bindings(['_abi', '_name']))
	})
})
it('disjoint new exports do not perturb earlier allocations', () => {
	samples((names) => {
		const original = planContractBindings(names, ['_']).contracts
		const combined = planContractBindings([...names, 'Unrelated'], ['_']).contracts
		expect(combined.slice(0, -1)).toEqual(original)
	})
})
it('an artifacts contract alone determines whether the aggregate is emitted across all formats', () => {
	samples((names) => {
		const input = Object.fromEntries(names.map((n) => [n, { abi: [] }])) as unknown as Artifacts
		const expected = names.includes('artifacts') ? 0 : 1
		for (const mode of ['ts', 'cjs', 'mjs', 'dts'] as const) {
			const text = runSync(generateRuntime(input, mode, true, '@tevm/contract'))
			const matches = text.match(
				/^(?:module\.exports\.artifacts = \{|export const artifacts = \{|export declare const artifacts: \{)/gm,
			)
			expect(matches?.length ?? 0).toBe(expected)
		}
	})
})
it('bytecode toggles never rename the local bindings of collision-heavy modules', () => {
	samples((names) => {
		const input = Object.fromEntries(
			names.map((name) => [name, { abi: [], evm: { bytecode: { object: '00' } } }]),
		) as unknown as Artifacts
		const calls = (code: boolean) =>
			runSync(generateRuntime(input, 'ts', code, 'tevm/contract')).match(/^.*= createContract\(.*$/gm)
		expect(calls(true)).toHaveLength(names.length)
		expect(calls(false)).toEqual(calls(true))
	})
})
