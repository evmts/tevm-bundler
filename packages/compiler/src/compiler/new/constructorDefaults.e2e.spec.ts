import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Solc, SolcRemapping } from '@tevm/solc'
import solc from 'solc'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CompileBaseOptions } from './compiler/CompileBaseOptions.js'
import { createCompiler } from './createCompiler.js'

const localSolc = { ...solc, semver: solc.version().split('+')[0] } as unknown as Solc

// Fail instead of downloading a compiler.
vi.mock('./compiler/internal/getSolc.js', () => ({
	getSolc: async () => {
		throw new Error('Test must use the installed solc')
	},
}))

const MAIN = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Math} from "@lib/Math.sol";
contract Main {
	function run(uint256 x) external pure returns (uint256) { return Math.double(x); }
}`
const MATH = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
library Math {
	function double(uint256 x) external pure returns (uint256) { return x * 2; }
}`
const SHADOW = 'function shadowed() external pure returns (uint256) { return 1; }'

const ADDRESS_A = '11'.repeat(20)
const ADDRESS_B = '22'.repeat(20)
const UNLINKED = /__\$[a-f0-9]{34}\$__/

let dir: string
let main: string
let math: string

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'tevm-defaults-'))
	mkdirSync(join(dir, 'vendor'))
	main = join(dir, 'Main.sol')
	math = join(dir, 'vendor', 'Math.sol')
	writeFileSync(main, MAIN)
	writeFileSync(math, MATH)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const remappings = (): SolcRemapping => [`@lib/=${dir}/vendor/`]
const libraries = (address: string) => ({ [math]: { Math: `0x${address}` } })

const methods = [
	'compileSources',
	'compileFiles',
	'compileFilesSync',
	'compileSourcesWithShadow',
	'compileFilesWithShadow',
	'compileFilesWithShadowSync',
] as const

type Settings = Pick<CompileBaseOptions, 'remappings' | 'libraries'>
const compileMain = async (method: (typeof methods)[number], defaults: Settings, overrides: Settings = {}) => {
	const compiler = createCompiler({
		solc: localSolc,
		compilationOutput: ['abi', 'ast', 'evm.bytecode.object'],
		throwOnCompilationError: true,
		...defaults,
	})
	const sources = { [main]: MAIN, [math]: MATH }
	const files = [main, math]
	const options = { solcVersion: '0.8.39' as const, ...overrides }
	const injection = { ...options, injectIntoContractPath: main, injectIntoContractName: 'Main' }
	const run = () => {
		switch (method) {
			case 'compileSources':
				return compiler.compileSources(sources, options)
			case 'compileFiles':
			case 'compileFilesSync':
				return compiler[method](files, options)
			case 'compileSourcesWithShadow':
				return compiler.compileSourcesWithShadow(sources, SHADOW, injection)
			case 'compileFilesWithShadow':
			case 'compileFilesWithShadowSync':
				return compiler[method](files, SHADOW, injection)
		}
	}
	const result = await run()
	return result.compilationResult[main]?.contract['Main']?.evm?.bytecode?.object
}

describe.each(methods)('%s constructor defaults', (method) => {
	it('inherits remappings', async () => {
		const code = await compileMain(method, { remappings: remappings() })
		expect(code).toMatch(UNLINKED)
	})

	it('inherits libraries', async () => {
		// Per-call remappings isolate library inheritance.
		const code = await compileMain(method, { libraries: libraries(ADDRESS_A) }, { remappings: remappings() })
		expect(code).toContain(ADDRESS_A)
		expect(code).not.toMatch(UNLINKED)
	})

	it('replaces defaults with non-empty overrides', async () => {
		const code = await compileMain(
			method,
			{ remappings: ['@lib/=/missing/'], libraries: libraries(ADDRESS_A) },
			{ remappings: remappings(), libraries: libraries(ADDRESS_B) },
		)
		expect(code).toContain(ADDRESS_B)
		expect(code).not.toContain(ADDRESS_A)
	})

	it('clears defaults with empty overrides', async () => {
		const defaults = { remappings: remappings(), libraries: libraries(ADDRESS_A) }
		await expect(compileMain(method, defaults, { remappings: [] })).rejects.toThrow()

		const code = await compileMain(method, defaults, {
			remappings: remappings(),
			libraries: {},
		})
		expect(code).toMatch(UNLINKED)
		expect(code).not.toContain(ADDRESS_A)
	})
})
