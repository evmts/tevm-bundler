import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { formatItem, needsJsonAbi } from '../src/humanReadable.js'
import { generateContractModule, generateRuntimeJs } from '../src/index.js'
import { compileMarket, createRandom, randomArtifacts } from './support/artifacts.mjs'
import { contractPackageUrl, loadReference } from './support/dependencies.mjs'

const reference = await loadReference()
const CASES = Number(process.env['CASES'] ?? 1500)

const corpus = function* () {
	yield ['Market with bytecode', compileMarket(true)]
	yield ['Market', compileMarket(false)]
	for (let seed = 0; seed < CASES; seed++) {
		const random = createRandom(seed)
		yield [`seed ${seed}`, randomArtifacts(random, { bytecode: random.chance(0.7), anonymous: random.chance(0.3) })]
	}
}

test('ts, mjs and cjs are byte-identical to @tevm/runtime', () => {
	for (const [label, artifacts] of corpus()) {
		for (const moduleType of ['ts', 'mjs', 'cjs']) {
			for (const includeBytecode of [true, false]) {
				assert.equal(
					generateContractModule(artifacts, moduleType, includeBytecode, '@tevm/contract'),
					reference(artifacts, moduleType, includeBytecode, '@tevm/contract'),
					`${label} ${moduleType} ${includeBytecode}`,
				)
			}
		}
	}
})

test('the drop-in entry point accepts both JSON shapes of the native export', () => {
	const artifacts = compileMarket(true)
	const expected = reference(artifacts, 'mjs', true, 'tevm/contract')
	assert.equal(generateRuntimeJs(JSON.stringify(artifacts), 'mjs', true, 'tevm/contract'), expected)
	assert.equal(generateRuntimeJs(JSON.stringify(Object.entries(artifacts)), 'MJS', true, 'tevm/contract'), expected)
})

test('generated modules run against the real @tevm/contract', async () => {
	const source = generateContractModule(compileMarket(true), 'mjs', true, '@tevm/contract').replace(
		"'@tevm/contract'",
		JSON.stringify(contractPackageUrl),
	)
	const { Market } = await import(`data:text/javascript,${encodeURIComponent(source)}`)
	const action = Market.withAddress(`0x${'11'.repeat(20)}`).read.receiptOf(1n)
	assert.deepEqual(action.args, [1n])
	assert.equal(action.functionName, 'receiptOf')
	assert.match(Market.bytecode, /^0x60/)
})

test('contracts with a parameter named `error` can be imported, which today they cannot', async () => {
	const input = { internalType: 'bytes', name: 'error', type: 'bytes' }
	const artifacts = {
		Account: {
			abi: [
				{
					inputs: [{ internalType: 'uint256', name: 'index', type: 'uint256' }, input],
					name: 'ExecuteError',
					type: 'error',
				},
				{ inputs: [input], name: 'report', outputs: [], stateMutability: 'nonpayable', type: 'function' },
			],
		},
	}
	const load = (source) =>
		import(
			`data:text/javascript,${encodeURIComponent(source.replace("'@tevm/contract'", JSON.stringify(contractPackageUrl)))}`
		)
	await assert.rejects(load(reference(artifacts, 'mjs', false, '@tevm/contract')), /Invalid ABI parameter/)
	const { Account } = await load(generateContractModule(artifacts, 'mjs', false, '@tevm/contract'))
	assert.deepEqual(Account.abi, artifacts.Account.abi)
	assert.deepEqual(Account.write.report('0x').args, ['0x'])
})

test('the JSON ABI is kept for every parameter name that signatures cannot round-trip', async () => {
	const { createContract } = await import(contractPackageUrl)
	const words =
		`abstract address after alias anonymous apply as assembly auto bool break byte bytes bytes32 calldata case catch
		constant constructor continue contract copyof default defined delete do else emit enum error event external fallback false
		final fixed for from function global hex if immutable implements import in indexed inline int int8 interface internal is
		leave let library macro mapping match memory modifier mutable new null of override partial payable pragma private promise
		public pure receive reference relocatable return returns revert sizeof static storage string struct super supports switch
		this throw transient true try tuple type typedef typeof uint uint256 unchecked unicode using var view virtual while _ $`
			.split(/\s+/)
			.filter(Boolean)
	const shapes = [
		(param) => ({ inputs: [param], name: 'f', outputs: [], stateMutability: 'view', type: 'function' }),
		(param) => ({ inputs: [], name: 'f', outputs: [param], stateMutability: 'view', type: 'function' }),
		(param) => ({ inputs: [param], name: 'E', type: 'event' }),
		(param) => ({ inputs: [{ components: [param], name: 'outer', type: 'tuple' }], name: 'E', type: 'error' }),
	]
	let rejected = 0
	for (const name of words) {
		for (const shape of shapes) {
			const abi = [shape({ name, type: 'uint256' })]
			let roundTrips = false
			try {
				// `uint256 indexed` parses, but as an unnamed indexed parameter.
				roundTrips = JSON.stringify(createContract({ name: 'X', humanReadableAbi: abi.map(formatItem) }).abi).includes(
					`"name":${JSON.stringify(name)}`,
				)
			} catch {
				rejected++
			}
			assert.equal(needsJsonAbi(abi), !roundTrips, formatItem(abi[0]))
		}
	}
	assert.ok(rejected > 160)
})

test('invalid requests are rejected', () => {
	const artifacts = compileMarket(false)
	assert.throws(() => generateContractModule({}, 'mjs', false, '@tevm/contract'), /No artifacts provided/)
	assert.throws(
		() => generateContractModule(artifacts, /** @type {any} */ ('wasm'), false, '@tevm/contract'),
		/module type/,
	)
	assert.throws(
		() => generateContractModule(artifacts, 'mjs', false, /** @type {any} */ ("x'; alert(1)//")),
		/contract package/,
	)
	assert.throws(() => generateRuntimeJs('{', 'mjs', false, '@tevm/contract'), SyntaxError)
})

const leanPath = process.env['LEAN_NATIVE']
test('the lean native core prints the same text', {
	skip: !leanPath && 'set LEAN_NATIVE to a built .node file',
}, () => {
	const lean = createRequire(import.meta.url)(/** @type {string} */ (leanPath))
	for (const [label, artifacts] of corpus()) {
		for (const moduleType of ['ts', 'mjs', 'cjs', 'dts']) {
			for (const includeBytecode of [true, false]) {
				assert.equal(
					lean.generateRuntimeJs(JSON.stringify(artifacts), moduleType, includeBytecode, '@tevm/contract'),
					reference(artifacts, moduleType, includeBytecode, '@tevm/contract'),
					`${label} ${moduleType} ${includeBytecode}`,
				)
			}
		}
	}
})
