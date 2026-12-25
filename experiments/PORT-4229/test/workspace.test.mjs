import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createProject } from '../bench/setup.mjs'
import { loadSolc } from '../src/deps.mjs'
import { SolidityIndex } from '../src/index.mjs'
import { SolcIndex } from '../src/solcIndex.mjs'
import { applyEdits, RenameRefused, Workspace } from '../src/workspace.mjs'

const root = createProject()
const file = (name) => path.join(root, name)
const app = file('src/app.ts')
const shop = file('contracts/Shop.sol')
const ledger = file('contracts/Ledger.sol')
const fees = file('contracts/lib/Fees.sol')
const workspace = new Workspace({ root, Index: SolidityIndex })
const at = (name, needle, delta = 0) => workspace.text(name).indexOf(needle) + delta

const compile = (texts, outputs) => {
	const sources = Object.fromEntries(
		workspace.index.files().map((name) => [name, { content: texts.get(name) ?? workspace.text(name) }]),
	)
	const settings = { metadata: { appendCBOR: false, bytecodeHash: 'none' }, outputSelection: { '*': { '*': outputs } } }
	const output = JSON.parse(loadSolc().compile(JSON.stringify({ language: 'Solidity', sources, settings })))
	return { output, errors: (output.errors ?? []).filter(({ severity }) => severity === 'error') }
}
const bytecodes = (output) =>
	Object.values(output.contracts).flatMap((contracts) =>
		Object.entries(contracts).map(([name, { evm }]) => `${name}:${evm.deployedBytecode.object}`),
	)

test('both indexes agree on valid code', () => {
	const other = new Workspace({ root, Index: SolcIndex })
	for (const [name, needle, delta] of [
		[app, 'write.credit', 7],
		[app, 'read.balanceOf', 6],
		[app, 'events.OrderPlaced', 8],
		[shop, 'super.credit', 7],
		[shop, 'order.price.cut', 13],
		[shop, 'Status.Open', 8],
	]) {
		const offset = at(name, needle, delta)
		const expected = other.definition(name, offset)
		assert.equal(expected.length, 1, needle)
		assert.deepEqual(workspace.definition(name, offset), expected, needle)
		const spans = (found) => found.refs.map((ref) => `${ref.file}:${ref.s}`).sort()
		assert.deepEqual(spans(workspace.references(name, offset)), spans(other.references(name, offset)), needle)
	}
	assert.equal(workspace.moduleText(shop), other.moduleText(shop))
})

test('a signature change reaches TypeScript while another body is unfinished', () => {
	const clean = workspace.text(shop)
	assert.deepEqual(workspace.tsDiagnostics(app), [])
	const changed = clean
		.replace('calldata fee) external', 'calldata fee, uint256 tip) external')
		.replace('uint256 fee = order.price.cut(order.fee);', 'uint256 fee = order.')
	assert.equal(workspace.setText(shop, changed), true)
	assert.match(workspace.tsDiagnostics(app)[0].message, /requires 3|not assignable/)
	// Negative control: a body edit is invisible to TypeScript.
	workspace.setText(shop, clean)
	assert.deepEqual(workspace.tsDiagnostics(app), [])
	assert.equal(workspace.setText(shop, clean.replace('id = orders.length;', 'id = orders.')), false)
	workspace.setText(shop, clean)
})

test('a half typed signature keeps the previous types', () => {
	const clean = workspace.text(shop)
	const typed = ', uint256 tip'
	let accepted = false
	let held = 0
	for (let i = 1; i <= typed.length; i++) {
		workspace.setText(shop, clean.replace('calldata fee) external', `calldata fee${typed.slice(0, i)}) external`))
		accepted ||= !compile(new Map(), ['abi']).errors.length
		const errors = workspace.tsDiagnostics(app)
		// Before solc accepts any new signature, TypeScript must not complain either.
		if (!accepted) {
			assert.deepEqual(errors, [], `after '${typed.slice(0, i)}'`)
			held++
		}
	}
	assert.ok(held >= 3 && accepted)
	assert.equal(workspace.tsDiagnostics(app).length, 1)
	workspace.setText(shop, clean)
	assert.deepEqual(workspace.tsDiagnostics(app), [])
})

test('every offered rename in the fixture compiles, and internal ones keep the bytecode', () => {
	const baseline = compile(new Map(), ['evm.deployedBytecode.object'])
	assert.deepEqual(baseline.errors, [])
	const counts = { offered: 0, refused: 0, sameCode: 0 }
	for (const name of [shop, ledger, fees]) {
		for (const decl of workspace.index.declarations(name)) {
			let edits
			try {
				edits = workspace.rename(name, decl.s, 'renamed4229')
			} catch (error) {
				assert.ok(error instanceof RenameRefused, error.stack)
				counts.refused++
				continue
			}
			counts.offered++
			const texts = new Map([...edits].map(([target, list]) => [target, applyEdits(workspace.text(target), list)]))
			const { output, errors } = compile(texts, ['evm.deployedBytecode.object'])
			assert.deepEqual(errors, [], decl.name)
			if (['local', 'param', 'return'].includes(decl.role) && decl.parent?.kind !== 'error') {
				assert.deepEqual(bytecodes(output), bytecodes(baseline.output), decl.name)
				counts.sameCode++
			}
		}
	}
	assert.ok(counts.offered >= 30 && counts.sameCode >= 15 && counts.refused >= 1, JSON.stringify(counts))
})

test('a rename from TypeScript covers the override family and leaves the workspace unchanged', () => {
	const before = [app, shop, ledger].map((name) => workspace.text(name))
	const edits = workspace.rename(app, at(app, 'write.credit', 7), 'deposit')
	assert.deepEqual(
		[...edits.values()].reduce((sum, list) => sum + list.length, 0),
		8,
	)
	assert.deepEqual([...edits.keys()].map((name) => path.basename(name)).sort(), [
		'ILedger.sol',
		'Ledger.sol',
		'Shop.sol',
		'app.ts',
	])
	assert.deepEqual(
		[app, shop, ledger].map((name) => workspace.text(name)),
		before,
	)
	assert.deepEqual(workspace.tsDiagnostics(app), [])
})

test('unsafe renames are refused with a reason', () => {
	const refuse = (name, offset, newName, reason) => assert.throws(() => workspace.rename(name, offset, newName), reason)
	refuse(app, at(app, 'write.credit', 7), 'settle', /already exists/)
	refuse(app, at(app, 'write.credit', 7), 'while', /not a valid Solidity name/)
	refuse(app, at(app, 'write.credit', 7), 'a b', /not a valid Solidity name/)
	refuse(shop, at(shop, 'as Book', 4), 'Ledgers', /no Solidity symbol/)
	refuse(shop, at(shop, 'Book public', 1), 'Ledgers', /import alias/)
	refuse(fees, at(fees, 'uint16 bps;', 7), 'points', /app\.ts uses this name/)
	// The local `fee` would capture the renamed parameter.
	const clean = workspace.text(shop)
	workspace.setText(
		shop,
		clean.replace('uint256 fee = order.price', 'uint256 unknown = missing.settle(); uint256 fee = order.price'),
	)
	refuse(shop, at(shop, 'function settle', 9), 'close', /Cannot prove/)
	workspace.setText(shop, clean)
	refuse(shop, at(shop, 'function settle(uint256 id', 24), 'fee', /changes what other code means|already exists/)
})
