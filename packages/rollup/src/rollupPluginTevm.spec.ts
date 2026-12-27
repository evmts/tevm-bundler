import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rollup } from 'rollup'
import { describe, expect, it } from 'vitest'
import { rollupPluginTevm } from './index.js'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Counter {
	uint256 public count;
}`

describe('rollupPluginTevm', () => {
	it('creates an independent Rollup plugin for each build', () => {
		const plugin = rollupPluginTevm()
		expect(plugin).not.toBe(rollupPluginTevm())
		expect(plugin.name).toBe('@tevm/rollup-plugin')
		expect(plugin.buildStart).toBeTypeOf('function')
		expect(plugin.resolveId).toBeTypeOf('function')
		expect(plugin.load).toBeTypeOf('function')
	})

	it('exports contracts by name and includes deployment bytecode only for scripts', async () => {
		using project = mkdtempDisposableSync(fileURLToPath(new URL('../rollup-test-', import.meta.url)))
		const input = join(project.path, 'main.js')
		const file = join(project.path, 'bundle.mjs')
		writeFileSync(join(project.path, 'Counter.sol'), source)
		writeFileSync(join(project.path, 'Counter.s.sol'), source)
		writeFileSync(input, "export { Counter } from './Counter.sol'\nexport { Counter as Script } from './Counter.s.sol'")
		const bundle = await rollup({
			input,
			external: ['@tevm/contract', 'tevm/contract'],
			plugins: [rollupPluginTevm({ solc: '0.8.39' })],
		})
		try {
			await bundle.write({ file, format: 'es' })
			const { Counter, Script } = await import(pathToFileURL(file).href)
			expect(Counter.name).toBe('Counter')
			expect(Counter.read.count().functionName).toBe('count')
			expect(Counter.bytecode).toBeUndefined()
			expect(Script.read.count().functionName).toBe('count')
			expect(Script.bytecode).toMatch(/^0x[0-9a-f]+$/i)
			expect(Script.deployedBytecode).toMatch(/^0x[0-9a-f]+$/i)
		} finally {
			await bundle.close()
		}
	})
})
