import assert from 'node:assert/strict'
import test from 'node:test'
import * as kernel from '@tevm/contract'
import { encodeFunctionData } from 'viem'
import { compile, isRead, loadBaseline, loadCorpus, resolved, sample } from '../support/fixtures.mjs'

const baseline = loadBaseline()
const candidate = (contracts, kind, bytecode) => resolved(contracts, kind, bytecode, '@tevm/contract')

/** Runs a generated CommonJS module the way Node would, against the real contract kernel. */
const load = (source) => {
	const module = { exports: {} }
	const require = (id) => {
		assert.equal(id, '@tevm/contract')
		return kernel
	}
	new Function('module', 'exports', 'require', source)(module, module.exports, require)
	return module.exports
}

/** Everything a consumer can observe on a contract, with each action creator called. */
const observe = (contract, abi) => {
	const actions = (creators) =>
		Object.fromEntries(
			Object.entries(creators).map(([name, creator]) => {
				const overloads = abi.filter((item) => item.type === 'function' && item.name === name)
				const calls = overloads.map(({ inputs }) => creator(...inputs.map((input) => sample(input).value)))
				return [name, { ...creator, calls }]
			}),
		)
	const { read, write, events, deploy, withAddress, withCode, ...data } = contract
	return {
		...data,
		read: actions(read),
		write: actions(write),
		events: Object.fromEntries(
			Object.entries(events).map(([name, creator]) => [name, { ...creator, call: creator({ fromBlock: 1n }) }]),
		),
		deploy: contract.bytecode ? deploy(1n) : undefined,
	}
}

test('observable contracts equal the Rust crate for every corpus contract', () => {
	const corpus = loadCorpus()
	const names = Object.keys(corpus)
	assert.ok(names.length > 300, `corpus has ${names.length} contracts`)
	for (const bytecode of [false, true]) {
		const today = load(baseline(corpus, 'cjs', bytecode))
		const next = load(candidate(corpus, 'cjs', bytecode))
		assert.deepEqual(Object.keys(next), Object.keys(today))
		assert.deepEqual(next.artifacts, today.artifacts)
		for (const name of names) {
			const address = '0x1111111111111111111111111111111111111111'
			assert.deepEqual(observe(next[name], corpus[name].abi), observe(today[name], corpus[name].abi), name)
			assert.deepEqual(
				observe(next[name].withAddress(address).withCode('0x60'), corpus[name].abi),
				observe(today[name].withAddress(address).withCode('0x60'), corpus[name].abi),
				name,
			)
		}
	}
})

test('contracts that throw at import today load, and encode the calls solc expects', () => {
	const contracts = compile('Exchange.sol')
	for (const [name, message] of [
		['Exchange', /protected Solidity keyword/],
		['Sides', /not a valid ABI type/],
	]) {
		const only = { [name]: contracts[name] }
		assert.throws(() => load(baseline(only, 'cjs', true)), message, `${name} is expected to fail today`)
		const contract = load(candidate(only, 'cjs', true))[name]
		assert.equal(contract.name, name)
		assert.equal(contract.bytecode, `0x${contracts[name].evm.bytecode.object}`)
	}
	// Selectors come from solc, so this does not depend on either generator being right.
	const { Exchange } = load(candidate(contracts, 'cjs', true))
	const { abi, evm } = contracts.Exchange
	let checked = 0
	for (const item of abi.filter(({ type }) => type === 'function')) {
		const action = Exchange[isRead(item) ? 'read' : 'write'][item.name](
			...item.inputs.map((input) => sample(input).value),
		)
		const canonical = ({ type, components }) =>
			components ? `(${components.map(canonical).join(',')})${type.slice(5)}` : type
		const selector = evm.methodIdentifiers[`${item.name}(${item.inputs.map(canonical).join(',')})`]
		assert.ok(encodeFunctionData(action).startsWith(`0x${selector}`), item.name)
		checked++
	}
	assert.equal(checked, 7)
	assert.deepEqual(Exchange.events.RelayFailed().abi[0].inputs[1], { type: 'string', name: 'error' })
})

test('anonymous events keep their flag', () => {
	const contracts = compile(
		'A.sol',
		'contract A { event Secret(uint256 indexed id) anonymous; event Open(uint256 id); }',
	)
	const { A } = load(candidate(contracts, 'cjs', false))
	const flags = Object.fromEntries(A.abi.map(({ name, anonymous }) => [name, anonymous]))
	assert.deepEqual(flags, { Secret: true, Open: undefined })
	assert.equal(load(baseline(contracts, 'cjs', false)).A.abi.find(({ name }) => name === 'Secret').anonymous, true)
})
