import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { LspClient, positionOf } from '../bench/lspClient.mjs'
import { createProject } from '../bench/setup.mjs'
import { experimentServer } from '../bench/subjects.mjs'

test('a session over stdio reports, recovers and refuses without exiting', async () => {
	const root = createProject()
	const shop = path.join(root, 'contracts/Shop.sol')
	const text = readFileSync(shop, 'utf8')
	const client = new LspClient(process.execPath, [experimentServer], root)
	try {
		const { capabilities } = await client.initialize(root)
		assert.equal(capabilities.definitionProvider, true)
		client.open(shop, 'solidity', text)
		const position = positionOf(text, 'function settle', 0, 10)
		const textDocument = { uri: pathToFileURL(shop).href }

		const reported = client.waitForDiagnostics(
			shop,
			({ diagnostics }) => diagnostics.some(({ source }) => source === 'solc'),
			20_000,
		)
		client.change(shop, text.replace('orders.length;', 'orders.length'))
		const [problem] = (await reported).diagnostics
		assert.match(problem.message, /Expected ';'/)

		const cleared = client.waitForDiagnostics(shop, ({ diagnostics }) => !diagnostics.length, 20_000)
		client.change(shop, text)
		assert.ok(await cleared)

		await assert.rejects(
			client.request('textDocument/rename', { textDocument, position, newName: 'credit' }),
			/already exists/,
		)
		await assert.rejects(client.request('textDocument/unknown', {}), /Unsupported/)
		const edit = await client.request('textDocument/rename', { textDocument, position, newName: 'close' })
		assert.deepEqual(
			edit.documentChanges.map(({ edits }) => edits.length),
			[1],
		)
		assert.equal(client.exited, false)
	} finally {
		client.stop()
	}
})
