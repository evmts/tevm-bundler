import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { language } from './language.js'
import { plugin } from './plugin.js'

const host = vi.hoisted(() => {
	const order: string[] = []
	const events = new Map<string, (params?: unknown) => unknown>()
	const register = (name: string) => (listener: (params?: unknown) => unknown) => {
		order.push(name)
		events.set(name, listener)
	}
	const connection = {
		onInitialize: register('initialize'),
		onInitialized: register('initialized'),
		onShutdown: register('shutdown'),
		listen: vi.fn(() => {
			order.push('listen')
		}),
	}
	const watchFiles = vi.fn(() => {
		order.push('watch')
	})
	const server = {
		initialize: vi.fn(),
		initialized: vi.fn(() => {
			order.push('ready')
		}),
		fileWatcher: { watchFiles },
		shutdown: vi.fn(),
	}
	const createServer = vi.fn(() => server)
	const createConnection = vi.fn(() => connection)
	const project = { kind: 'project' }
	const createTypeScriptProject = vi.fn((_ts: unknown, _options: unknown, _factory: () => unknown) => project)
	const tsServices = [{ name: 'fixture-semantic' }, { name: 'fixture-syntactic' }]
	const createServices = vi.fn((_ts: unknown) => tsServices)
	return {
		connection,
		server,
		createConnection,
		createServer,
		createTypeScriptProject,
		project,
		createServices,
		tsServices,
		events,
		order,
	}
})
vi.mock('@volar/language-server/node.js', () => ({
	createConnection: host.createConnection,
	createServer: host.createServer,
	createTypeScriptProject: host.createTypeScriptProject,
}))
vi.mock('volar-service-typescript', () => ({ create: host.createServices }))
vi.mock('./SolFile.js', () => ({ SolFile: class {} }))

// Register the real entrypoint once against an in-memory Volar transport.
await import('./index.js')
const startup = [...host.order]
const initialProjects = host.createTypeScriptProject.mock.calls.length
const initialServerCalls = host.server.initialize.mock.calls.length
const params = { rootUri: 'file:///editor', capabilities: { workspace: { configuration: true } } }
const capabilities = { capabilities: { hoverProvider: true } }
host.server.initialize.mockReturnValue(capabilities)
const response = host.events.get('initialize')?.(params)
const initArgs = host.server.initialize.mock.calls[0] ?? []
const projectArgs = host.createTypeScriptProject.mock.calls[0]
const preReady = [...host.order]
host.events.get('initialized')?.()
const ready = [...host.order]
const watched = host.server.fileWatcher.watchFiles.mock.calls[0] as unknown as [string[]]

describe('server entrypoint', () => {
	it('creates one Volar server from the connection that listens', () => {
		expect(host.createConnection).toHaveBeenCalledTimes(1)
		expect(host.createServer).toHaveBeenCalledWith(host.connection)
		expect(host.createServer).toHaveBeenCalledTimes(1)
	})

	it('registers all lifecycle callbacks before accepting messages', () => {
		expect(startup.at(-1)).toBe('listen')
		expect(startup.slice(0, -1).sort()).toEqual(['initialize', 'initialized', 'shutdown'])
	})

	it('defers project construction and server initialization until the client handshake', () => {
		expect(initialProjects).toBe(0)
		expect(initialServerCalls).toBe(0)
	})

	it('forwards client initialization parameters without dropping capabilities', () => {
		expect(initArgs[0]).toBe(params)
	})

	it('returns the server capability negotiation result', () => {
		expect(response).toBe(capabilities)
	})

	it('passes the project returned by the TypeScript factory to Volar', () => {
		expect(initArgs[1]).toBe(host.project)
		expect(projectArgs?.[0]).toBe(ts)
	})

	it('provides the Solidity language plugin through the project factory callback', () => {
		expect(projectArgs?.[2]()).toEqual({ languagePlugins: [language] })
	})

	it('passes every TypeScript service alongside the Solidity service at startup', () => {
		expect(initArgs[2]).toEqual([expect.objectContaining({ name: 'tevm-solidity' }), ...host.tsServices])
	})

	it('delays file watching until after initialized has been delivered', () => {
		expect(preReady).not.toContain('watch')
		expect(ready.slice(-2)).toEqual(['ready', 'watch'])
	})

	it('watches recursive Solidity, source, JSX and configuration globs once', () => {
		expect(host.server.fileWatcher.watchFiles).toHaveBeenCalledTimes(1)
		expect([...watched[0]].sort()).toEqual(['**/*.js', '**/*.json', '**/*.jsx', '**/*.sol', '**/*.ts', '**/*.tsx'])
	})

	it('propagates asynchronous shutdown completion to the connection', async () => {
		const closed = Promise.resolve('closed')
		host.server.shutdown.mockReturnValueOnce(closed)
		expect(await host.events.get('shutdown')?.()).toBe('closed')
		expect(host.server.shutdown).toHaveBeenCalledTimes(1)
	})
})

describe('Volar configuration', () => {
	it('uses the same TypeScript API for language services and project construction', () => {
		plugin()
		expect(host.createServices).toHaveBeenLastCalledWith(ts)
	})

	it('registers Solidity as mixed content with deferred script detection', () => {
		expect(language.typescript?.extraFileExtensions).toEqual([
			{ extension: 'sol', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
		])
	})

	it('does not claim workspace-wide or cross-file Solidity diagnostics', () => {
		const service = plugin().servicePlugins.find((entry) => entry.name === 'tevm-solidity')
		expect(service?.capabilities.diagnosticProvider).toEqual({
			interFileDependencies: false,
			workspaceDiagnostics: false,
		})
	})

	it('keeps client mutations to extension lists isolated from later registrations', () => {
		const first = plugin()
		first.watchFileExtensions.push('scratch')
		expect(plugin().watchFileExtensions).not.toContain('scratch')
	})

	it('removing services from one project does not deregister them for the next project', () => {
		const first = plugin()
		first.servicePlugins.length = 0
		first.languagePlugins.length = 0
		const next = plugin()
		expect(next.languagePlugins).toEqual([language])
		expect(next.servicePlugins.map((s) => s.name)).toEqual(['tevm-solidity', 'fixture-semantic', 'fixture-syntactic'])
	})
})
