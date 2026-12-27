import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer, type Rollup } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { vitePluginTevm } from './index.js'

const fixtureDirectory = fileURLToPath(new URL('./fixtures', import.meta.url))

const contractSource = (name: string, method: string) =>
	`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract ${name} { function ${method}() external pure returns (uint256) { return 1; } }`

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

	it('bundles two Solidity contracts imported from one entry', async () => {
		const temp = path.resolve(fixtureDirectory, '../../tmp')
		mkdirSync(temp, { recursive: true })
		using project = mkdtempDisposableSync(path.join(temp, 'vite-multi-'))
		const entry = path.join(project.path, 'entry.js')
		writeFileSync(path.join(project.path, 'First.s.sol'), contractSource('First', 'alpha'))
		writeFileSync(path.join(project.path, 'Second.s.sol'), contractSource('Second', 'beta'))
		writeFileSync(entry, "export { First } from './First.s.sol'\nexport { Second } from './Second.s.sol'\n")
		const result = await build({
			root: project.path,
			configFile: false,
			logLevel: 'silent',
			plugins: [vitePluginTevm()],
			build: {
				write: false,
				rolldownOptions: {
					external: ['@tevm/contract', 'tevm/contract'],
				},
				lib: { entry, formats: ['es'] },
			},
		})
		const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
		const chunk = outputs.flatMap((output) => output.output).find((item) => item.type === 'chunk' && item.isEntry) as
			| Rollup.OutputChunk
			| undefined
		const code = chunk?.code ?? ''
		expect([...(chunk?.exports ?? [])].sort()).toEqual(['First', 'Second'])
		expect(code).toContain('function alpha()')
		expect(code).toContain('function beta()')
		const bytecodes = [...code.matchAll(/\bbytecode:\s*"(0x[0-9a-f]+)"/g)].map((match) => match[1])
		expect(bytecodes).toHaveLength(2)
		expect(new Set(bytecodes).size).toBe(2)
	}, 30_000)

	it('bundles a Solidity import whose path contains spaces', async () => {
		const temp = path.resolve(fixtureDirectory, '../../tmp')
		mkdirSync(temp, { recursive: true })
		using project = mkdtempDisposableSync(path.join(temp, 'vite-spaces-'))
		const entry = path.join(project.path, 'entry.js')
		mkdirSync(path.join(project.path, 'my contracts'))
		writeFileSync(path.join(project.path, 'my contracts', 'Spaced Name.sol'), contractSource('Spaced', 'gamma'))
		writeFileSync(entry, "export { Spaced } from './my contracts/Spaced Name.sol'\n")
		const result = await build({
			root: project.path,
			configFile: false,
			logLevel: 'silent',
			plugins: [vitePluginTevm()],
			build: {
				write: false,
				rolldownOptions: {
					external: ['@tevm/contract', 'tevm/contract'],
				},
				lib: { entry, formats: ['es'] },
			},
		})
		const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[]
		const chunk = outputs.flatMap((output) => output.output).find((item) => item.type === 'chunk' && item.isEntry) as
			| Rollup.OutputChunk
			| undefined
		expect(chunk?.exports).toEqual(['Spaced'])
		expect(chunk?.code).toContain('createContract')
		expect(chunk?.code).toContain('function gamma()')
	}, 30_000)
})
