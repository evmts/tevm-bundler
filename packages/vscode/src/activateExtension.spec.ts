import { describe, expect, it, vi } from 'vitest'
import { activateExtension, supportedLanguages } from './activateExtension.js'

describe('VS Code extension activation', () => {
	it('maps .sol to Solidity and activates for each document selector', () => {
		const manifest = require('../package.json')
		expect(manifest.contributes?.languages).toContainEqual(
			expect.objectContaining({ id: 'solidity', extensions: expect.arrayContaining(['.sol']) }),
		)
		expect([...manifest.activationEvents].sort()).toEqual(supportedLanguages.map((id) => `onLanguage:${id}`).sort())
	})

	it('starts the TEVM language client with the shipped server and language selectors', async () => {
		const start = vi.fn(async () => undefined)
		const stop = vi.fn(async () => undefined)
		const createClient = vi.fn(() => ({ start, stop }))
		const activateAutoInsertion = vi.fn(() => ({ dispose: vi.fn() }))
		const addLanguageClient = vi.fn()
		const extensionExports = { volarLabs: { version: '2.3.1' } }
		const createLabsInfo = vi.fn(() => ({ extensionExports, addLanguageClient }))
		const result = await activateExtension(
			{ fsPath: '/extension' },
			{
				joinPath: (base, ...segments) => ({ fsPath: [base.fsPath, ...segments].join('/') }),
				createClient,
				activateAutoInsertion,
				createLabsInfo,
				transportKindIpc: 'ipc',
				languageServerProtocol: { protocol: true },
			},
		)

		expect(start).toHaveBeenCalledOnce()
		expect(createClient).toHaveBeenCalledWith(
			'tevm-language-server',
			'Tevm Language Server',
			{
				run: {
					module: '/extension/dist/server.js',
					transport: 'ipc',
					options: { execArgv: [] },
				},
				debug: {
					module: '/extension/dist/server.js',
					transport: 'ipc',
					options: { execArgv: ['--nolazy', '--inspect=6009'] },
				},
			},
			{
				documentSelector: [{ language: 'solidity' }, { language: 'typescript' }, { language: 'javascript' }],
				initializationOptions: {},
			},
		)
		expect(activateAutoInsertion).toHaveBeenCalledWith(
			[{ language: 'solidity' }, { language: 'typescript' }, { language: 'javascript' }],
			result.client,
		)
		expect(createLabsInfo).toHaveBeenCalledWith({ protocol: true })
		expect(addLanguageClient).toHaveBeenCalledWith(result.client)
		expect(result.exports).toBe(extensionExports)
		await result.client.stop()
		expect(stop).toHaveBeenCalledOnce()
	})

	it('does not register integrations when the language client fails to start', async () => {
		const start = vi.fn(async () => {
			throw new Error('start failed')
		})
		const stop = vi.fn(async () => undefined)
		const createClient = vi.fn(() => ({ start, stop }))
		const activateAutoInsertion = vi.fn(() => ({ dispose: vi.fn() }))
		const addLanguageClient = vi.fn()
		const createLabsInfo = vi.fn(() => ({ extensionExports: {}, addLanguageClient }))

		await expect(
			activateExtension(
				{ fsPath: '/extension' },
				{
					joinPath: (base, ...segments) => ({ fsPath: [base.fsPath, ...segments].join('/') }),
					createClient,
					activateAutoInsertion,
					createLabsInfo,
					transportKindIpc: 'ipc',
					languageServerProtocol: { protocol: true },
				},
			),
		).rejects.toThrow('start failed')

		expect(stop).not.toHaveBeenCalled()
		expect(activateAutoInsertion).not.toHaveBeenCalled()
		expect(createLabsInfo).not.toHaveBeenCalled()
		expect(addLanguageClient).not.toHaveBeenCalled()
	})

	it.each(['activateAutoInsertion', 'createLabsInfo', 'addLanguageClient'])(
		'stops the started client and preserves the original error when %s throws',
		async (failingStep) => {
			const setupError = new Error(`${failingStep} failed`)
			const failAt = (step: string) => {
				if (step === failingStep) throw setupError
			}
			const start = vi.fn(async () => undefined)
			const stop = vi.fn(async () => {
				throw new Error('stop failed')
			})

			await expect(
				activateExtension(
					{ fsPath: '/extension' },
					{
						joinPath: (base, ...segments) => ({ fsPath: [base.fsPath, ...segments].join('/') }),
						createClient: () => ({ start, stop }),
						activateAutoInsertion: () => {
							failAt('activateAutoInsertion')
							return { dispose: vi.fn() }
						},
						createLabsInfo: () => {
							failAt('createLabsInfo')
							return { extensionExports: {}, addLanguageClient: () => failAt('addLanguageClient') }
						},
						transportKindIpc: 'ipc',
						languageServerProtocol: { protocol: true },
					},
				),
			).rejects.toBe(setupError)

			expect(start).toHaveBeenCalledOnce()
			expect(stop).toHaveBeenCalledOnce()
		},
	)
})
