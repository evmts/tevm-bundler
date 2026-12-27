import { expect, it, vi } from 'vitest'
import type { ExtensionContext } from 'vscode'
import { activate, deactivate } from './extension.js'

const mocks = vi.hoisted(() => ({
	start: vi.fn(async () => undefined),
	stop: vi.fn(async () => undefined),
	autoInsertion: { dispose: vi.fn() },
	extensionExports: { volarLabs: {} },
}))

vi.mock('vscode', () => ({
	Uri: { joinPath: () => ({ fsPath: '/extension/dist/server.js' }) },
}))
vi.mock('vscode-languageclient/node', () => ({
	TransportKind: { ipc: 1 },
	LanguageClient: class {
		start = mocks.start
		stop = mocks.stop
	},
}))
vi.mock('@volar/language-server/protocol', () => ({}))
vi.mock('@volar/vscode', () => ({
	activateAutoInsertion: () => mocks.autoInsertion,
	createLabsInfo: () => ({ extensionExports: mocks.extensionExports, addLanguageClient: vi.fn() }),
}))

it('registers listeners for disposal by VS Code and stops the client once', async () => {
	const context = { subscriptions: [], extensionUri: { fsPath: '/extension' } } as unknown as ExtensionContext
	expect(await activate(context)).toBe(mocks.extensionExports)
	expect(context.subscriptions).toEqual([mocks.autoInsertion])
	expect(mocks.start).toHaveBeenCalledOnce()
	await deactivate()
	expect(deactivate()).toBeUndefined()
	expect(mocks.stop).toHaveBeenCalledOnce()
})
