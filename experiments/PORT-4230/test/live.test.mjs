import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createConfig, createProject, watchApp } from '../lib/watchApp.js'

const template = fileURLToPath(new URL('../demo/app', import.meta.url))
const home = process.cwd()
/** @type {(() => Promise<unknown>)[]} */
const cleanups = []
after(async () => {
	for (const cleanup of cleanups) await cleanup()
	process.chdir(home)
})

/** Opens the demo app in watch mode with two deposits made. */
const open = async (/** @type {'current' | 'improved' | 'live'} */ engine, connect = true) => {
	const directory = await createProject(`test-${engine}`, template)
	process.chdir(directory)
	const watcher = await watchApp(
		createConfig(directory, engine, engine === 'live' ? './entry-live.js' : './entry-current.js'),
	)
	cleanups.push(watcher.close)
	assert.equal((await watcher.nextBuild(0)).hasErrors(), false)
	await watcher.settle()
	const page = watcher.load()
	const app = await page.start()
	/** @type {any[]} */
	const events = []
	const listen = (/** @type {any} */ event) => events.push(event)
	if (engine === 'live' && connect) page.connectLiveChain(app.chain, { onSwap: listen, onRefuse: listen })
	await app.deposit(1000n)
	await app.deposit(1000n)
	const edit = async (
		/** @type {string} */ name,
		/** @type {(source: string) => string} */ change,
		timeout = 60_000,
	) => {
		const path = join(directory, 'contracts', name)
		const source = await readFile(path, 'utf8').catch(() => '')
		const next = change(source)
		assert.notEqual(next, source)
		const result = await watcher.edit(path, next, page, timeout)
		await page.settled?.()
		return result
	}
	return { app, page, events, edit, directory }
}

test('live: an edited import takes effect on the deployed contract and keeps state and immutables', async () => {
	const { app, events, edit } = await open('live')
	const result = await edit('Fees.sol', (s) => s.replace('/ 100', '/ 10'))
	assert.equal(result.outcome, 'updated')
	assert.equal(events[0].status, 'swapped')
	assert.deepEqual(events[0].accounts, [{ address: app.address, contract: './contracts/Vault.s.sol:Vault' }])
	assert.equal(await app.read('total'), 1980n)
	assert.equal(await app.read('cap'), 1_000_000n)
	assert.equal(await app.read('owner'), '0x00000000000000000000000000000000000000AA')
	assert.equal(await app.deposit(1000n), 900n)
})

test('live: contract objects the app already holds learn a new function', async () => {
	const { app, edit } = await open('live')
	await edit('Vault.s.sol', (s) =>
		s.replace(
			'function deposit',
			'function double() external view returns (uint256) { return total * 2; }\n\n    function deposit',
		),
	)
	assert.equal(await app.read('double'), 3960n)
	assert.equal(app.vault.address.toLowerCase(), app.address)
	assert.equal(app.vault.withAddress(app.address).read.double().functionName, 'double')
})

test('live: an unsafe edit changes nothing, and work continues from the code that is running', async () => {
	const { app, events, edit } = await open('live')
	const { chain, address } = app
	const code = await chain.getCode(address)
	await edit('Vault.s.sol', (s) =>
		s.replace('uint256 public total;', 'uint256 public epoch;\n    uint256 public total;'),
	)
	assert.equal(events[0].status, 'refused')
	assert.deepEqual(events[0].reasons, [
		'./contracts/Vault.s.sol:Vault: total moved from slot 1 to slot 2',
		'./contracts/Vault.s.sol:Vault: balances moved from slot 2 to slot 3',
	])
	assert.equal(await chain.getCode(address), code)
	assert.equal(await app.read('total'), 1980n)
	assert.equal(app.vault.read.epoch, undefined)

	await edit('Vault.s.sol', (s) =>
		s
			.replace('uint256 public epoch;\n    uint256 public total;', 'uint256 public total;')
			.replace('uint256 public immutable cap;', 'uint256 public immutable cap;\n    uint256 public epoch;'),
	)
	assert.equal(events[1].status, 'swapped')
	assert.equal(await app.read('total'), 1980n)
	assert.equal(await app.read('epoch'), 0n)
})

test('live: a new immutable is refused because only a constructor can set it', async () => {
	const { events, edit } = await open('live')
	await edit('Owned.sol', (s) =>
		s
			.replace('address public owner;', 'address public owner;\n    uint256 public immutable born;')
			.replace('owner = msg.sender;', 'owner = msg.sender;\n        born = 1;'),
	)
	assert.equal(events[0].status, 'refused')
	assert.match(events[0].reasons[0], /Owned\.born has no value yet/)
})

test('live: accounts running unknown code are reported and left alone', async () => {
	const { app, events, edit } = await open('live')
	// Creation code that deploys the single byte STOP.
	const stranger = await app.chain.deploy({ abi: [], bytecode: '0x60016000f3' })
	await edit('Fees.sol', (s) => s.replace('/ 100', '/ 10'))
	assert.equal(events[0].status, 'swapped')
	assert.deepEqual(events[0].untracked, [stranger])
	assert.equal(await app.chain.getCode(stranger), '0x00')
})

test('live: a failed write restores every account', async () => {
	const { app, page, events, edit } = await open('live')
	const second = await app.chain.deploy(app.vault, [7n])
	const codes = await Promise.all([app.address, second].map(app.chain.getCode))
	let writes = 0
	page.connectLiveChain(
		{
			...app.chain,
			setCode: async (/** @type {string} */ address, /** @type {string} */ code) => {
				if (++writes === 2) throw new Error('disk full')
				await app.chain.setCode(address, code)
			},
		},
		{ onRefuse: (/** @type {any} */ event) => events.push(event) },
	)
	await edit('Fees.sol', (s) => s.replace('/ 100', '/ 10'))
	assert.equal(events[0].status, 'failed')
	assert.deepEqual(await Promise.all([app.address, second].map(app.chain.getCode)), codes)
})

test('control: writing the new code without the checks corrupts the contract', async () => {
	const { app, page, edit } = await open('live', false)
	await edit('Vault.s.sol', (s) =>
		s.replace('uint256 public total;', 'uint256 public epoch;\n    uint256 public total;'),
	)
	const { Vault } = page
	await app.chain.setCode(app.address, Vault.deployedBytecode)
	assert.equal(await app.chain.call(Vault, app.address, 'cap'), 0n)
	assert.equal(await app.chain.call(Vault, app.address, 'epoch'), 1980n)
	assert.equal(await app.chain.call(Vault, app.address, 'total'), 0n)
})

test('control: today the same edit reloads the page', async () => {
	const { edit } = await open('current')
	assert.equal((await edit('Fees.sol', (s) => s.replace('/ 100', '/ 10'))).outcome, 'reload')
})

const broken = (/** @type {string} */ s) => s.replace('return amount / 100;', 'return amount / ;')

for (const engine of /** @type {const} */ (['improved', 'live'])) {
	test(`${engine}: an error in an import is located, and fixing the import recovers`, async () => {
		const { app, edit, directory } = await open(engine)
		const failed = await edit('Fees.sol', broken)
		assert.equal(failed.outcome, 'error')
		assert.match(failed.errors[0].message, new RegExp(`${directory}/contracts/Fees.sol:6:25`))
		assert.equal(await app.read('total'), 1980n)
		const fixed = await edit('Fees.sol', (s) => s.replace('amount / ;', 'amount / 10;'))
		assert.equal(fixed.outcome, engine === 'live' ? 'updated' : 'reload')
	})
}

test('control: today the error has no position, and what fixing the import does is recorded', async (context) => {
	const { edit } = await open('current')
	const failed = await edit('Fees.sol', broken)
	assert.equal(failed.outcome, 'error')
	assert.doesNotMatch(failed.errors[0].message, /Fees\.sol/)
	const fixed = await edit('Fees.sol', (s) => s.replace('amount / ;', 'amount / 10;'), 10_000)
	context.diagnostic(`after fixing the import: ${fixed.outcome}`)
	assert.equal(fixed.outcome, 'not rebuilt')
})
