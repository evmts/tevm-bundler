import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from '@volar/language-server/node.js'
import { expect, it } from 'vitest'

it('resolves a Solidity import and navigates to its declaration over stdio', { timeout: 30_000 }, async ({
	onTestFinished,
}) => {
	// Build beside the package dependencies without relying on pre-existing dist files.
	const root = mkdtempSync(path.resolve('.tevm-lsp-test-'))
	onTestFinished(() => rmSync(root, { recursive: true, force: true }))
	const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
	execFileSync(process.execPath, [tsc, '--noCheck', '--outDir', path.join(root, 'dist')])
	cpSync('bin', path.join(root, 'bin'), { recursive: true })
	cpSync('package.json', path.join(root, 'package.json'))

	const workspace = path.join(root, 'workspace')
	mkdirSync(workspace)
	const uri = (file: string) => pathToFileURL(path.join(workspace, file)).href
	const solidity = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Counter { uint public count; }'
	const source = "import { Counter } from './Counter.sol'\nCounter.name"
	writeFileSync(path.join(workspace, 'Counter.sol'), solidity)
	writeFileSync(path.join(workspace, 'app.ts'), source)
	writeFileSync(path.join(workspace, 'tevm.config.json'), '{}')
	writeFileSync(
		path.join(workspace, 'tsconfig.json'),
		'{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","types":[]}}',
	)
	writeFileSync(
		path.join(workspace, 'contract.d.ts'),
		"declare module '@tevm/contract' { export function createContract<T>(config: T): T }",
	)

	const child = spawn(process.execPath, [path.join(root, 'bin/tevm-lsp.cjs'), '--stdio'], {
		cwd: workspace,
		stdio: ['pipe', 'pipe', 'inherit'],
	})
	const client = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
	onTestFinished(() => {
		client.dispose()
		child.kill()
	})
	client.listen()
	await client.sendRequest('initialize', { processId: process.pid, rootUri: uri('.'), capabilities: {} })
	await client.sendNotification('initialized', {})
	for (const [file, languageId, text] of [
		['Counter.sol', 'solidity', solidity],
		['app.ts', 'typescript', source],
	] as const) {
		await client.sendNotification('textDocument/didOpen', {
			textDocument: { uri: uri(file), languageId, text, version: 1 },
		})
	}

	const reference = { textDocument: { uri: uri('app.ts') }, position: { line: 1, character: 2 } }
	const declaration = { textDocument: { uri: uri('Counter.sol') }, position: { line: 2, character: 10 } }
	for (const location of [reference, declaration]) {
		const hover = await client.sendRequest('textDocument/hover', location)
		expect(hover).toMatchObject({ contents: { value: expect.stringContaining('function count()') } })
	}
	expect(await client.sendRequest('textDocument/definition', reference)).toEqual([
		{
			uri: uri('Counter.sol'),
			range: { start: { line: 2, character: 9 }, end: { line: 2, character: 16 } },
		},
	])

	await client.sendNotification('textDocument/didChange', {
		textDocument: { uri: uri('Counter.sol'), version: 2 },
		contentChanges: [{ text: solidity.replace('count;', 'total;') }],
	})
	expect(await client.sendRequest('textDocument/hover', reference)).toMatchObject({
		contents: { value: expect.stringContaining('function total()') },
	})

	await client.sendRequest('shutdown', null)
	await client.sendNotification('exit')
})
