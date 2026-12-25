import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Rollup } from 'vite'
import { describe, expect, it } from 'vitest'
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
