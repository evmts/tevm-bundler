import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Solc } from '@tevm/solc'
import solc from 'solc'
import { describe, expect, it, vi } from 'vitest'
import { compileFiles } from './compiler/compileFiles.js'
import { createCompiler } from './createCompiler.js'

// Keep the standalone API offline. All three paths compile with the installed solc.
const localSolc = { ...solc, semver: solc.version().split('+')[0] } as unknown as Solc
vi.mock('./compiler/internal/getSolc.js', () => ({ getSolc: async () => localSolc }))

const astSource = () => {
	const output = solc.compile(
		JSON.stringify({
			language: 'Solidity',
			sources: {
				'Box.sol': {
					content:
						'pragma solidity ^0.8.20; contract Box { function answer() external pure returns(uint256){return 42;} }',
				},
			},
			settings: { outputSelection: { '*': { '': ['ast'] } } },
		}),
	)
	return JSON.stringify(JSON.parse(output).sources['Box.sol'].ast)
}

describe.each([
	{ ext: 'yul', language: 'Yul', source: () => 'object "Box" { code { mstore(0, 42) return(0, 32) } }' },
	{ ext: 'json', language: 'SolidityAST', source: astSource },
] as const)('inferred $language', ({ ext, language, source }) => {
	it.each(['standalone', 'compileFiles', 'compileFilesSync'] as const)(
		'matches explicit bytecode via %s',
		async (method) => {
			const temp = mkdtempSync(join(tmpdir(), 'tevm-language-'))
			try {
				const file = join(temp, `Box.${ext}`)
				writeFileSync(file, source())
				const compiler = createCompiler({ solc: localSolc })
				const compile = method === 'standalone' ? compileFiles : compiler[method]
				const run = (explicit: boolean) =>
					compile([file], {
						...(explicit ? { language } : {}),
						solcVersion: '0.8.39',
						compilationOutput: ['evm.bytecode.object', 'ast'],
						throwOnCompilationError: true,
					})
				const expected = (await run(true)).compilationResult[file]
				expect(expected).toHaveProperty('contract.Box.evm.bytecode.object', expect.stringMatching(/^[a-f0-9]+$/i))
				expect((await run(false)).compilationResult[file]).toEqual(expected)
			} finally {
				rmSync(temp, { recursive: true, force: true })
			}
		},
	)
})
