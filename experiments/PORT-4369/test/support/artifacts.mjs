import { readFileSync } from 'node:fs'
import path from 'node:path'
import { experiment, loadSolc } from './dependencies.mjs'

/** Mulberry32, so a failing case can be replayed from its seed. */
export const createRandom = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const below = (n) => Math.floor(next() * n)
	return { next, below, pick: (list) => list[below(list.length)], chance: (p) => next() < p }
}

/** Compiles the fixture with the output selection that `@tevm/compiler` uses. */
export const compileMarket = (includeBytecode) => {
	const solc = loadSolc()
	const content = readFileSync(path.join(experiment, 'contracts/Market.sol'), 'utf8')
	const selection = [
		'abi',
		'userdoc',
		...(includeBytecode ? ['evm.bytecode.object', 'evm.deployedBytecode.object'] : []),
	]
	const output = JSON.parse(
		solc.compile(
			JSON.stringify({
				language: 'Solidity',
				sources: { 'Market.sol': { content } },
				settings: { outputSelection: { '*': { '*': selection } } },
			}),
		),
	)
	const errors = (output.errors ?? []).filter((error) => error.severity === 'error')
	if (errors.length) throw new Error(errors.map((error) => error.formattedMessage).join('\n'))
	return output.contracts['Market.sol']
}

const SCALARS = [
	'address',
	'bool',
	'string',
	'bytes',
	'bytes4',
	'bytes32',
	'uint8',
	'uint48',
	'uint56',
	'int24',
	'uint256',
]
const LABELS = ['owner', 'amount', 'to', 'id', 'data', '$fee', '_x', 'nonce', 'constructor']

const randomParam = (random, depth, name) => {
	const suffix = random.chance(0.25) ? random.pick(['[]', '[2]', '[][3]', '[2][]']) : ''
	if (depth < 3 && random.chance(0.2)) {
		const components = Array.from({ length: 1 + random.below(3) }, (_, i) =>
			randomParam(random, depth + 1, random.chance(0.9) ? `${random.pick(LABELS)}${i}` : ''),
		)
		return { components, internalType: 'struct Fixture', name, type: `tuple${suffix}` }
	}
	const type = random.pick(SCALARS)
	return { internalType: type, name, type: `${type}${suffix}` }
}
const randomParams = (random, max) =>
	Array.from({ length: random.below(max + 1) }, (_, i) =>
		randomParam(random, 0, random.chance(0.85) ? `${random.pick(LABELS)}${i}` : ''),
	)

/** One contract in the shape solc prints, with overloads, nested tuples and awkward NatSpec. */
export const randomContract = (random, { items = 10, bytecode = true, anonymous = false } = {}) => {
	const abi = []
	if (random.chance(0.7)) {
		abi.push({
			inputs: randomParams(random, 3),
			stateMutability: random.pick(['payable', 'nonpayable']),
			type: 'constructor',
		})
	}
	for (let i = 0; i < items; i++) {
		const kind = random.pick(['function', 'function', 'function', 'event', 'error'])
		const name = `${kind === 'function' ? 'f' : kind === 'event' ? 'Ev' : 'Er'}${random.below(items)}`
		const inputs = randomParams(random, 3)
		if (kind === 'function') {
			abi.push({
				inputs,
				name,
				outputs: randomParams(random, 2),
				stateMutability: random.pick(['pure', 'view', 'payable', 'nonpayable']),
				type: kind,
			})
		} else if (kind === 'event') {
			abi.push({
				anonymous: anonymous && random.chance(0.5),
				inputs: inputs.map((input, j) => ({ indexed: j < 3 && random.chance(0.5), ...input })),
				name,
				type: kind,
			})
		} else abi.push({ inputs, name, type: kind })
	}
	if (random.chance(0.3)) abi.push({ stateMutability: random.pick(['payable', 'nonpayable']), type: 'fallback' })
	if (random.chance(0.3)) abi.push({ stateMutability: 'payable', type: 'receive' })
	const code = () => (random.chance(0.1) ? '' : `60${'0aBc__$f$__'.repeat(random.below(20))}`)
	return {
		abi,
		...(bytecode ? { evm: { bytecode: { object: code() }, deployedBytecode: { object: code() } } } : {}),
		userdoc: {
			kind: 'user',
			methods: random.chance(0.5)
				? {
						'f0()': { notice: 'ends */ early\nand `wraps` $' + '{here}' },
						__proto__x: { notice: 'é "quoted" \\ \u0001' },
					}
				: {},
			...(random.chance(0.5) ? { notice: 'First line\r\nsecond line */' } : {}),
			version: 1,
		},
	}
}

export const AWKWARD_NAMES = [
	'class',
	'Contract',
	'createContract',
	'artifacts',
	'__proto__',
	'_A',
	'A',
	'__A',
	'$',
	'eval',
	'_abiA',
	'_contractA',
]

export const randomArtifacts = (random, options) => {
	const entries = Array.from({ length: 1 + random.below(4) }, (_, i) => [
		random.chance(0.5) ? random.pick(AWKWARD_NAMES) : `Token${i}`,
		randomContract(random, options),
	])
	return Object.fromEntries(entries)
}

/** A contract with `count` functions, to show how cost grows with ABI size. */
export const wideContract = (count, seed = 7) => {
	const random = createRandom(seed)
	const abi = Array.from({ length: count }, (_, i) => ({
		inputs: [
			{ internalType: 'uint256', name: 'id', type: 'uint256' },
			{ internalType: 'address', name: 'owner', type: 'address' },
			...(random.chance(0.2)
				? [
						{
							components: [
								{ internalType: 'address', name: 'token', type: 'address' },
								{ internalType: 'uint256', name: 'amount', type: 'uint256' },
							],
							internalType: 'struct Price',
							name: 'price',
							type: 'tuple',
						},
					]
				: []),
		],
		name: `${i % 2 ? 'set' : 'get'}Value${i}`,
		outputs: i % 2 ? [] : [{ internalType: 'uint256', name: 'amount', type: 'uint256' }],
		stateMutability: i % 2 ? 'nonpayable' : 'view',
		type: 'function',
	}))
	return { abi, userdoc: { kind: 'user', methods: {}, version: 1 } }
}
