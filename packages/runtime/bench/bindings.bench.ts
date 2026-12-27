import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import { bench } from 'vitest'
import { generateRuntime } from '../src/index.js'
import { planContractBindings } from '../src/planContractBindings.js'

const options = { time: 200, warmupTime: 50, warmupIterations: 5, throws: true }
const names = Array.from({ length: 100 }, (_, i) => 'Coin' + i)
const ladder = Array.from({ length: 48 }, (_, i) => '_'.repeat(i) + 'Book')
const collisions = ['default', 'createContract', '_tevm_default', 'Contract', '_dirname', ...ladder]
const entries = Object.fromEntries(collisions.map((name) => [name, { abi: [] }])) as unknown as Artifacts
const events = Array.from({ length: 64 }, (_, i) => ({
	type: 'event',
	name: 'Change' + i,
	anonymous: i === 63,
	inputs: [{ name: 'id', type: 'uint256', indexed: true }],
}))
const eventModule = { Events: { abi: events } } as unknown as Artifacts
const methods = Object.fromEntries(
	names.map((name) => [name + '()', { notice: 'Read ' + name + '\nReturns the latest value.' }]),
)
const documented = {
	Registry: {
		abi: names.map((name) => ({ type: 'function', name, inputs: [], outputs: [], stateMutability: 'view' })),
		userdoc: { methods },
	},
} as unknown as Artifacts
bench(
	'allocate declaration helpers for 100 distinct exports',
	() => {
		const plan = planContractBindings(names, ['_name', '_abi'])
		if (plan.contracts.length !== 100) throw new Error('incomplete plan')
	},
	options,
)
bench(
	'allocate configurations through a deep underscore ladder',
	() => {
		const plan = planContractBindings(collisions, ['_'])
		if (plan.contracts.at(-1)?.locals['_']?.length !== 2 * ladder.length - 1 + 4)
			throw new Error('unexpected ladder allocation')
	},
	options,
)
bench(
	'generate a collision-heavy TypeScript module',
	() => {
		const text = runSync(generateRuntime(entries, 'ts', false, 'tevm/contract'))
		if (!text.includes(' as default }')) throw new Error('missing alias')
	},
	options,
)
bench(
	'serialize a structured anonymous-event ABI',
	() => {
		const text = runSync(generateRuntime(eventModule, 'mjs', false, 'tevm/contract'))
		if (!text.includes('Change63')) throw new Error('missing event')
	},
	options,
)
bench(
	'render declaration documentation for 100 methods',
	() => {
		const text = runSync(generateRuntime(documented, 'dts', false, '@tevm/contract'))
		if (!text.includes('@property Coin99()')) throw new Error('missing notice')
	},
	options,
)
