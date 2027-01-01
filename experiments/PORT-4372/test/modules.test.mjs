import assert from 'node:assert/strict'
import test from 'node:test'
import * as kernel from '@tevm/contract'
import { buildSync } from 'esbuild'
import { loadBaseline, loadCorpus, resolved } from '../support/fixtures.mjs'
import { check } from '../support/project.mjs'

const baseline = loadBaseline()
const candidate = (contracts, kind, bytecode = false) => resolved(contracts, kind, bytecode, '@tevm/contract')
const KINDS = ['cjs', 'mjs', 'ts', 'dts']

const load = (source) => {
	const module = { exports: {} }
	new Function('module', 'exports', 'require', source)(module, module.exports, () => kernel)
	return module.exports
}

/** mulberry32, so a failing case can be replayed from its seed. */
const makeRandom = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const randomContracts = (random) => {
	const pick = (list) => list[Math.floor(random() * list.length)]
	const many = (limit, make) => Array.from({ length: Math.floor(random() * (limit + 1)) }, (_, i) => make(i))
	const parameters = (depth) =>
		many(4, (i) => {
			const array = pick(['', '', '[]', '[3]', '[2][]'])
			const name = pick(['', `p${i}`, `$v${i}`, `from${i}`])
			if (depth > 0 && random() < 0.3)
				return { name, type: `tuple${array}`, components: [{ name: 'x', type: 'bool' }, ...parameters(depth - 1)] }
			return {
				name,
				type: `${pick(['address', 'bool', 'bytes', 'bytes32', 'string', 'uint8', 'uint48', 'uint56', 'int256'])}${array}`,
			}
		})
	const item = () => {
		const type = pick(['function', 'function', 'function', 'event', 'error', 'constructor', 'fallback', 'receive'])
		const name = pick(['a', 'b', 'transfer', '$x', '_y', 'Z9'])
		if (type === 'function') {
			return {
				type,
				name,
				inputs: parameters(2),
				outputs: parameters(1),
				stateMutability: pick(['pure', 'view', 'nonpayable', 'payable']),
			}
		}
		if (type === 'event') {
			return {
				type,
				name,
				anonymous: random() < 0.1,
				inputs: parameters(1).map((p) => ({ ...p, indexed: random() < 0.5 })),
			}
		}
		if (type === 'error') return { type, name, inputs: parameters(1) }
		if (type === 'constructor') return { type, inputs: parameters(1), stateMutability: pick(['nonpayable', 'payable']) }
		return { type, stateMutability: type === 'receive' ? 'payable' : pick(['nonpayable', 'payable']) }
	}
	// solc emits at most one constructor, fallback and receive function per contract.
	const abi = () => {
		const seen = new Set()
		return many(9, item).filter(({ type }) => {
			if (!['constructor', 'fallback', 'receive'].includes(type)) return true
			return !seen.has(type) && seen.add(type)
		})
	}
	const names = [
		'A',
		'Token',
		'_A',
		'class',
		'Contract',
		'artifacts',
		'0',
		'a-b',
		'λ',
		'𝒳',
		'ﬀ',
		'__proto__',
		'',
		'$Call',
		'_A$Abi',
		'Tevm$30',
		'a*/b',
		'a\nb',
	]
	const hex = () =>
		many(6, () =>
			Math.floor(random() * 256)
				.toString(16)
				.padStart(2, '0'),
		).join('')
	return Array.from(new Set(many(5, () => pick(names)))).map((name) => [
		name,
		{
			abi: abi(),
			evm: { bytecode: { object: pick(['', '0x']) + hex() }, deployedBytecode: { object: hex().toUpperCase() } },
		},
	])
}

test('2,000 random contract sets load to the same values as the Rust crate', () => {
	let compared = 0
	for (let seed = 0; seed < 2_000; seed++) {
		const contracts = randomContracts(makeRandom(seed))
		const bytecode = seed % 2 === 0
		const today = baseline(contracts, 'cjs', bytecode)
		const next = candidate(contracts, 'cjs', bytecode)
		if (contracts.length === 0) {
			assert.equal(next, today)
			continue
		}
		const expected = load(today)
		const actual = load(next)
		assert.deepEqual(Object.keys(actual), Object.keys(expected), `seed ${seed}`)
		for (const [name, value] of Object.entries(expected.artifacts)) {
			const { abi, ...rest } = value
			const { abi: nextAbi, ...nextRest } = Object.getOwnPropertyDescriptor(actual.artifacts, name).value
			assert.deepEqual(nextRest, rest, `seed ${seed} ${JSON.stringify(name)}`)
			assert.equal(nextAbi === undefined, abi === undefined, `seed ${seed} ${JSON.stringify(name)}`)
			compared++
		}
	}
	assert.ok(compared > 4_000, `${compared} contracts compared`)
})

test('all module kinds parse, bind once and type-check for awkward names', () => {
	const files = {}
	for (let seed = 0; seed < 60; seed++) {
		const contracts = randomContracts(makeRandom(seed))
		files[`t${seed}.ts`] = `${candidate(contracts, 'ts', true)}\nexport {}\n`
		files[`d${seed}.d.ts`] = candidate(contracts, 'dts', true)
		files[`m${seed}.mjs`] = `${candidate(contracts, 'mjs', true)}\nexport {}\n`
	}
	const { diagnostics } = check(files, Object.keys(files), { skipLibCheck: false, allowJs: true })
	assert.deepEqual(
		diagnostics
			.slice(0, 3)
			.map(({ file, text, message }) => ({ file, text: text.slice(0, 200), message: message.slice(0, 300) })),
		[],
	)
})

test('output does not depend on input form or order, and repeats exactly', () => {
	const pairs = [
		['B', { abi: [] }],
		['A', { abi: [] }],
		['ﬀ', {}],
		['𝒳', {}],
	]
	for (const kind of KINDS) {
		const expected = candidate(pairs, kind)
		assert.equal(candidate([...pairs].reverse(), kind), expected)
		assert.equal(candidate(Object.fromEntries(pairs), kind), expected)
		assert.equal(candidate(JSON.stringify(Object.fromEntries(pairs)), kind), expected)
	}
	// UTF-8 byte order, which differs from UTF-16 order for the last two names.
	assert.deepEqual(Object.keys(load(candidate(pairs, 'cjs')).artifacts), ['A', 'B', 'ﬀ', '𝒳'])
	assert.deepEqual(Object.keys(load(baseline(pairs, 'cjs', false)).artifacts), ['A', 'B', 'ﬀ', '𝒳'])
})

test('hostile names and NatSpec stay inside comments and strings', () => {
	const text = '*/ globalThis.pwned = true /*\n */ globalThis.pwned = true //\u2028globalThis.pwned = true'
	const contracts = {
		[text]: {
			abi: [
				{
					type: 'function',
					name: 'f',
					inputs: [{ name: '"; globalThis.pwned = true; "', type: 'uint256' }],
					outputs: [],
					stateMutability: 'view',
				},
			],
			userdoc: { notice: text, methods: { 'f(uint256)': { notice: text } } },
			devdoc: { details: text, methods: { 'f(uint256)': { details: text, params: { [text]: text } } } },
		},
	}
	const [contract] = Object.values(load(candidate(contracts, 'cjs')))
	assert.equal(contract.name, text)
	assert.equal(globalThis.pwned, undefined)
	const { diagnostics } = check(
		{ 'a.d.ts': candidate(contracts, 'dts'), 'b.ts': candidate(contracts, 'ts') },
		['a.d.ts', 'b.ts'],
		{ skipLibCheck: false },
	)
	assert.deepEqual(diagnostics, [])
})

test('malformed input is an InvalidArg error, as at the N-API boundary', () => {
	const contract = (value) => [{ A: value }, 'mjs', true, '@tevm/contract']
	const cases = [
		['{', 'mjs', true, '@tevm/contract'],
		['null', 'mjs', true, '@tevm/contract'],
		[[['A']], 'mjs', true, '@tevm/contract'],
		[{ A: 1 }, 'mjs', true, '@tevm/contract'],
		contract({ abi: {} }),
		contract({ abi: [{ type: 'unknown' }] }),
		contract({ abi: [{ type: 'function' }] }),
		contract({ abi: [{ type: 'function', name: 'f', inputs: [{}] }] }),
		contract({ abi: [{ type: 'function', name: 'f', stateMutability: 'often' }] }),
		contract({ evm: { bytecode: { object: ['60'] } } }),
		[{}, 'umd', true, '@tevm/contract'],
		[{}, 'mjs', true, 'left-pad'],
	]
	for (const args of cases) {
		assert.throws(() => resolved(...args), { code: 'InvalidArg' }, JSON.stringify(args))
		// Rust reports a missing contract body differently per wire form, so it only has to throw.
		assert.throws(() => baseline.raw(...args), JSON.stringify(args))
	}
	assert.equal(resolved('{}', 'MJS', true, 'tevm/contract'), baseline({}, 'MJS', true))
})

test('bundlers drop contracts an application does not use', () => {
	const corpus = loadCorpus()
	const names = ['ERC20', 'Governor', 'Pool', 'Safe', 'SwapRouter']
	const contracts = Object.fromEntries(names.map((name) => [name, corpus[name]]))
	const bundle = (source) => {
		// An entry point keeps its exports; an imported module does not, which is the case that matters.
		const contents = `${source.replaceAll('export const', 'const')}\nconsole.log(ERC20)`
		const settings = { bundle: true, minify: true, format: 'esm', write: false, external: ['@tevm/contract'] }
		return buildSync({ stdin: { contents, loader: 'js' }, ...settings }).outputFiles[0].text
	}
	const today = bundle(baseline(contracts, 'mjs', true))
	const next = bundle(candidate(contracts, 'mjs', true))
	assert.ok(today.includes('SwapRouter') && next.includes('ERC20') && !next.includes('SwapRouter'))
	assert.ok(next.length * 10 < today.length, `${next.length} and ${today.length} bytes`)
})
