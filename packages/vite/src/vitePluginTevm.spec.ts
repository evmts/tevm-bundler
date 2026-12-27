import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, type Rollup } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { vitePluginTevm } from './index.js'

const fixtureDirectory = fileURLToPath(new URL('./fixtures', import.meta.url))

describe('vitePluginTevm', () => {
	it('compiles a real Solidity import into a Vite module', async () => {
		const result = await build({
			root: fixtureDirectory,
			logLevel: 'silent',
			plugins: [vitePluginTevm()],
			build: {
				write: false,
				rolldownOptions: {
					external: ['@tevm/contract', 'tevm/contract'],
				},
				lib: {
					entry: path.join(fixtureDirectory, 'entry.ts'),
					formats: ['es'],
				},
			},
		})
		const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
		const code = outputs.flatMap((output) => output.output).find((item) => item.type === 'chunk')?.code
		expect(code).toContain('createContract')
		expect(code).toContain('increment')
		expect(code).toContain('number')
		expect(code).toMatch(/bytecode:\s*"0x[0-9a-f]+"/)
	}, 30_000)

	it('refreshes a development transform after a Solidity change', async () => {
		const temp = path.resolve(fixtureDirectory, '../../tmp')
		mkdirSync(temp, { recursive: true })
		using project = mkdtempDisposableSync(path.join(temp, 'vite-dev-'))
		const source = path.join(project.path, 'Counter.sol')
		const write = (name: string) =>
			writeFileSync(
				source,
				`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Counter { uint public ${name}; }`,
			)
		write('count')
		const server = await createServer({
			root: project.path,
			appType: 'custom',
			configFile: false,
			logLevel: 'silent',
			plugins: [vitePluginTevm({ solc: '0.8.39' })],
			server: { middlewareMode: true, hmr: false, ws: false, watch: null },
			optimizeDeps: { noDiscovery: true, include: [] },
		})
		try {
			expect(server.httpServer).toBeNull()
			const transform = async () => (await server.transformRequest('/Counter.sol'))?.code
			expect(await transform()).toContain('function count()')
			write('balance')
			// Exercise Vite's file-change handler without depending on OS watcher timing.
			server.watcher.emit('change', source)
			await vi.waitFor(async () => expect(await transform()).toContain('function balance()'))
			expect(await transform()).not.toContain('function count()')
		} finally {
			await server.close()
		}
	}, 30_000)

	it('bundles a generated .sol.ts sidecar instead of parsing the Solidity source', async () => {
		const result = await build({
			root: fixtureDirectory,
			logLevel: 'silent',
			plugins: [vitePluginTevm()],
			resolve: { alias: { '@contracts': path.join(fixtureDirectory, 'sidecar') } },
			build: {
				write: false,
				lib: {
					entry: path.join(fixtureDirectory, 'sidecar/entry.ts'),
					formats: ['es'],
				},
			},
		})
		const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
		const code = outputs.flatMap((output) => output.output).find((item) => item.type === 'chunk')?.code
		expect(code).toContain('typescript sidecar')
		expect(code).toContain('javascript sidecar')
		expect(code).not.toContain('createContract')
	}, 30_000)
})
