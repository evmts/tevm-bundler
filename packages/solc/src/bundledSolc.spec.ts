import solc from 'solc'
import { expect, expectTypeOf, it, vi } from 'vitest'
import manifest from '../package.json' with { type: 'json' }
import { createSolc, releases, type SolcInputDescription, type SolcOutput } from './index.js'

it('loads the runtime dependency locally and resolves imports for both input formats', async () => {
	const remote = vi.spyOn(solc, 'loadRemoteVersion').mockImplementation(() => {
		throw new Error('The pinned compiler should load locally')
	})
	try {
		const release = manifest.dependencies.solc as keyof typeof releases
		const compiler = await createSolc(release)
		expect(compiler.version()).toBe(solc.version())
		expect(compiler.semver()).toBe(solc.semver())
		expect(compiler.license()).toBe(solc.license())
		expect(compiler.version().startsWith(releases[release].slice(1))).toBe(true)

		const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
		const input: SolcInputDescription = {
			language: 'Solidity',
			sources: { 'Box.sol': { content: `${header}import "./Base.sol"; contract Box is Base {}` } },
			settings: {
				outputSelection: { '*': { '*': ['abi'] } },
				modelChecker: {
					engine: 'none',
					timeout: 20000,
					targets: [
						'underflow',
						'overflow',
						'assert',
						'constantCondition',
						'divByZero',
						'balance',
						'popEmptyArray',
						'outOfBounds',
					],
				},
			},
		}
		const callbacks = {
			import: vi.fn((path: string) =>
				path === 'Base.sol' ? { contents: `${header}contract Base {uint public count;}` } : { error: path },
			),
		}
		const output = compiler.compile(input, callbacks)
		const json = compiler.compile(JSON.stringify(input), callbacks)
		expectTypeOf(output).toEqualTypeOf<SolcOutput>()
		expectTypeOf(json).toEqualTypeOf<string>()
		expect(callbacks.import).toHaveBeenCalledTimes(2)
		expect(output.contracts?.['Box.sol']?.['Box']?.abi).toContainEqual(expect.objectContaining({ name: 'count' }))
		expect(JSON.parse(json)).toEqual(output)
	} finally {
		remote.mockRestore()
	}
})
