import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { requirejsFileAccessObject, requirejsPluginTevm } from './index.js'
import { requirejsFileAccessObject as definedFileAccessObject } from './requirejsFileAccessObject.js'
import { requirejsPluginTevm as definedPlugin } from './requirejsPluginTevm.js'

describe('@tevm/requirejs-plugin', () => {
	it('exports exactly the public API from the entry point', async () => {
		const entryPoint = await import('./index.js')
		expect(Object.keys(entryPoint).sort()).toEqual(['requirejsFileAccessObject', 'requirejsPluginTevm'])
	})

	it('re-exports the bindings of the defining modules by identity', () => {
		expect(requirejsPluginTevm).toBe(definedPlugin)
		expect(requirejsFileAccessObject).toBe(definedFileAccessObject)
	})

	it('exposes a callable plugin factory and a file access object', () => {
		expect(requirejsPluginTevm).toBeTypeOf('function')
		expect(requirejsFileAccessObject).toBeTypeOf('object')
	})

	it('loads the README contract and prefers an executable sidecar on the next request', async () => {
		using project = mkdtempDisposableSync(join(tmpdir(), 'tevm-requirejs-'))
		const name = 'Counter.sol'
		const req = { toUrl: (resource: string) => join(project.path, resource) }
		const plugin = requirejsPluginTevm()
		const load = async () => {
			const result = Promise.withResolvers<string>()
			await plugin.load(name, req, { fromText: result.resolve, error: result.reject }, {})
			return result.promise
		}
		requirejsFileAccessObject.writeFileSync(
			req.toUrl(name),
			'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Counter { uint256 public count; }',
		)
		const compiled = await load()
		expect(compiled).toContain("define(['@tevm/contract']")
		expect(compiled).toContain('Counter')
		expect(compiled).toContain('count')
		const sidecar = 'define([], () => ({ Counter: {} }))'
		requirejsFileAccessObject.writeFileSync(req.toUrl(`${name}.js`), sidecar)
		expect(await load()).toBe(sidecar)
	})
})
