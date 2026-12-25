// Differential fuzz against the original @tevm/runtime-rs addon.
//
//   node test/differential.mjs <path to runtime-rs/index.js or a built addon> [cases] [seed]
//
// Every case runs both generators on the same JSON. Accepted inputs must give identical bytes, and an
// input that one rejects the other must reject too. One difference is known and counted separately: the
// original also type-checks fields that it never prints, such as userdoc. The candidate skips them.

import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { readContracts } from '../src/contracts.mjs'
import { emitModule } from '../src/emit.mjs'
import { bytesSource } from '../src/reader.mjs'

const [addon, cases = '4000', seed = '4377'] = process.argv.slice(2)
if (!addon) throw new Error('usage: node test/differential.mjs <runtime-rs index.js or addon> [cases] [seed]')
const { generateRuntimeJs: original } = createRequire(import.meta.url)(resolve(addon))

let state = Number(seed) >>> 0
const random = () => {
	state = (state + 0x6d2b79f5) >>> 0
	let t = Math.imul(state ^ (state >>> 15), 1 | state)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}
const below = (n) => Math.floor(random() * n)
const pick = (list) => list[below(list.length)]
const chance = (p) => random() < p
const times = (max, make) => Array.from({ length: below(max + 1) }, make)

const NAMES = [
	'A',
	'B',
	'Counter',
	'Contract',
	'class',
	'eval',
	'artifacts',
	'createContract',
	'__proto__',
	'_A',
	'__A',
	'',
	'0',
	'A-B',
	'λ',
	'Ünï',
	'\u{10400}x',
	'\uffe6',
	'a"b',
	'a\\b',
	'a\nb',
	'a\u0000b',
	'a*/b',
	'\u2028',
	'Tevm$30',
	'Tevm$',
	'constructor',
	'toString',
	'_ContractType',
	'😀',
	'a\u200cb',
]
const TYPES = [
	'uint256',
	'uint',
	'address',
	'bytes',
	'string',
	'bool',
	'bytes32[]',
	'uint8[3][]',
	'Lib.Kind',
	'Lib.',
	'tuple',
	'(uint256,bool)',
	'tuple(uint8, address)[2]',
	'()',
	'uint256[1]',
	'tuplex',
]
const BAD_TYPES = [
	'',
	'uint256[',
	'uint256[0]',
	'uint256[-1]',
	'1x',
	'uint256 storage',
	'uint256[]x',
	'(uint256',
	'λ',
	'a.b.c',
	'(a,,b)',
]
const IDENTS = ['', 'x', '_y', '$z', 'amount', 'transferFrom', 'b1']

const parameter = (indexed, depth = 0) => {
	const isTuple = depth < 3 && chance(0.25)
	return {
		...(chance(0.95) && { name: pick(IDENTS) }),
		type: isTuple ? `tuple${pick(['', '[]', '[2][]'])}` : pick(TYPES),
		...(isTuple && { components: [parameter(false, depth + 1), ...times(2, () => parameter(false, depth + 1))] }),
		...(chance(0.7) && {
			internalType: pick(['uint256', 'contract IERC20', 'struct A.B[]', 'enum E', 'address payable', 'A.B.C', '']),
		}),
		...(indexed && chance(0.8) && { indexed: chance(0.5) }),
	}
}
const mutability = () =>
	chance(0.85)
		? { stateMutability: pick(['view', 'pure', 'payable', 'nonpayable']) }
		: chance(0.5)
			? { payable: chance(0.5), constant: false }
			: {}
const item = () =>
	pick([
		() => ({
			type: 'function',
			name: pick(IDENTS),
			inputs: times(3, () => parameter()),
			outputs: times(2, () => parameter()),
			...mutability(),
		}),
		() => ({ type: 'function', name: pick(IDENTS), inputs: times(3, () => parameter()), outputs: [], ...mutability() }),
		() => ({ type: 'event', name: pick(IDENTS), inputs: times(3, () => parameter(true)), anonymous: chance(0.15) }),
		() => ({ type: 'error', name: pick(IDENTS), inputs: times(2, () => parameter()) }),
	])()
const abi = () => {
	const items = times(6, item)
	if (chance(0.4)) items.push({ type: 'constructor', inputs: times(2, () => parameter()), ...mutability() })
	if (chance(0.2)) items.splice(below(items.length + 1), 0, { type: 'fallback', ...mutability() })
	if (chance(0.2)) items.push({ type: 'receive', stateMutability: 'payable' })
	return items
}
const digits = () => {
	const text = Array.from({ length: pick([0, 1, 2, 7, 8, 40, 300, 2000]) }, () => pick('0123456789abcdef')).join('')
	const hex = chance(0.25) ? text.toUpperCase() : text
	return `${chance(0.2) ? '0x' : ''}${hex}${chance(0.1) ? '__$71f3b2$__' : ''}`
}
const code = () => ({
	...(chance(0.3) && { opcodes: 'PUSH1 0x80 "quoted" \\ ', sourceMap: '1:2:3;;' }),
	...(chance(0.3) && { linkReferences: {} }),
	object: digits(),
})
const contract = () => ({
	...(chance(0.95) && { abi: chance(0.03) ? null : abi() }),
	...(chance(0.3) && { userdoc: { kind: 'user', methods: {}, version: 1 }, devdoc: { kind: 'dev', methods: {} } }),
	...(chance(0.9) && {
		evm: {
			...(chance(0.95) && { bytecode: chance(0.05) ? null : code() }),
			...(chance(0.9) && {
				deployedBytecode: chance(0.05) ? null : { ...code(), ...(chance(0.3) && { immutableReferences: {} }) },
			}),
			...(chance(0.3) && { methodIdentifiers: { 'a()': 'deadbeef' } }),
		},
	}),
})

// JSON text varies in ways that JSON.stringify never produces: spacing, escapes, repeated names.
const print = (contracts) => {
	let text = chance(0.3) ? JSON.stringify(contracts, null, pick([1, 2, '\t'])) : JSON.stringify(contracts)
	if (chance(0.1))
		text = text.replace(/"object":\s*"(\w)/g, (_, c) => `"object":"\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
	if (chance(0.1))
		text = text.replace(/a/g, (c, at) => (text[at - 1] === '"' && text.slice(at, at + 5) === 'abi":' ? '\\u0061' : c))
	if (chance(0.1)) text = ` \r\n\t${text}\n `
	return text
}
const corrupt = (text) =>
	pick([
		() => text.slice(0, below(text.length)),
		() => `${text}x`,
		() => text.replace(/"type":"[a-z0-9]+"/, `"type":${JSON.stringify(pick(BAD_TYPES))}`),
		() => text.replace('"stateMutability":"', '"stateMutability":"x'),
		() => text.replace('"anonymous":', '"anon":'),
		() => text.replace('"object":', '"obj":'),
		() => text.replace('"name":"', '"name":"9'),
		() => text.replace('"inputs":[', '"inputs":[1,'),
		() => text.replace('"abi":[', '"abi":[],"abi":['),
		() => text.replace(/[}\]]/, ''),
	])()

const candidate = (json, format, bytecode, contractPackage, windowBytes) => {
	const source = bytesSource(new TextEncoder().encode(json))
	const pieces = []
	const options = { format, includeBytecode: bytecode, contractPackage, windowBytes }
	emitModule(source, readContracts(source, windowBytes), options, (b) => pieces.push(Buffer.from(b)))
	return Buffer.concat(pieces).toString()
}
const attempt = (run) => {
	try {
		return { value: run() }
	} catch (error) {
		return { error: error.message }
	}
}

const tally = { identical: 0, bothRejected: 0, badUnusedFieldSkipped: 0 }
for (let i = 0; i < Number(cases); i++) {
	const contracts = Object.fromEntries([])
	for (const name of new Set(times(5, () => pick(NAMES)))) {
		Object.defineProperty(contracts, name, { value: contract(), enumerable: true, configurable: true })
	}
	let json = print(contracts)
	if (chance(0.25)) json = corrupt(json)
	const intact = json
	if (chance(0.05)) json = json.replace(/"kind":\s*"user"/, '"kind":5')
	const hasBadUnusedField = json !== intact
	const format = pick(['mjs', 'ts', 'cjs', 'dts'])
	const args = [format, chance(0.7), pick(['@tevm/contract', 'tevm/contract'])]
	const expected = attempt(() => original(json, ...args))
	const actual = attempt(() => candidate(json, ...args, pick([16, 17, 31, 64, 1000, 1 << 18])))
	if (expected.value !== undefined && expected.value === actual.value) tally.identical++
	else if (expected.error && actual.error) tally.bothRejected++
	else if (expected.error && hasBadUnusedField) tally.badUnusedFieldSkipped++
	else {
		console.error(JSON.stringify({ case: i, args, json, expected, actual }, null, 2).slice(0, 6000))
		throw new Error(`case ${i} differs from the original`)
	}
}
console.log(
	JSON.stringify({ host: `${process.platform}-${process.arch}`, cases: Number(cases), seed: Number(seed), ...tally }),
)
if (tally.identical < Number(cases) / 2) throw new Error('too few accepted cases to be meaningful')
