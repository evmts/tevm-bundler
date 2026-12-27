import type { Logger } from '@tevm/logger'
import type { Solc } from '@tevm/solc'
import solc from 'solc'
import type { SourceUnit } from 'solc-typed-ast'
import { expect, it, vi } from 'vitest'
import { compileEntry, createSolcInput } from './createSolcInput.js'
import { mergeOptions } from './new/compiler/internal/mergeOptions.js'
import { validateFiles } from './new/compiler/internal/validateFiles.js'
import { validateShadowOptions } from './new/compiler/internal/validateShadowOptions.js'

const seed = Number(process.env['FUZZ_SEED'] ?? 0x3af105)
const runs = Number(process.env['FUZZ_RUNS'] ?? 25)
const logger = { warn: vi.fn(), debug: vi.fn(), error: vi.fn() } as unknown as Logger
function generate(check: (int: (size: number) => number) => void) {
	if (!Number.isSafeInteger(runs) || runs < 1 || !Number.isSafeInteger(seed)) throw new Error('invalid fuzz settings')
	let state = seed >>> 0
	const int = (size: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * size)
	}
	for (let run = 0; run < runs; run++) {
		try {
			check(int)
		} catch (cause) {
			throw new Error('FUZZ_SEED=' + seed + ' run=' + run, { cause })
		}
	}
}
it('output fields obey independent AST, code and map selections without duplicates', () => {
	generate((int) => {
		const ast = Boolean(int(2)),
			code = Boolean(int(2)),
			maps = Boolean(int(2))
		const selection = createSolcInput({}, ast, code, maps).settings?.outputSelection?.['*']
		const fields = selection?.['*'] ?? []
		expect(new Set(fields).size).toBe(fields.length)
		expect(fields.filter((f) => f.endsWith('.sourceMap'))).toHaveLength(maps ? 2 : 0)
		expect(fields.filter((f) => f.endsWith('.object'))).toHaveLength(code ? 2 : 0)
		expect(fields.includes('metadata')).toBe(ast)
		expect(Boolean(selection?.[''])).toBe(ast)
	})
})
it('the retry decision follows the complete diagnostic set regardless of position', () => {
	generate((int) => {
		const ast = Boolean(int(2)),
			code = Boolean(int(2))
		const errors = Array.from({ length: int(15) }, () => {
			const mask = int(8)
			return {
				severity: mask & 1 ? 'error' : 'warning',
				type: mask & 2 ? 'CompilerError' : 'TypeError',
				message: mask & 4 ? 'Stack too deep' : 'invalid',
			}
		})
		let calls = 0
		const compiler = { compile: () => (++calls === 1 ? { errors } : {}) } as unknown as Solc
		compileEntry(compiler, {}, ast, code)
		const retry =
			ast &&
			!code &&
			errors.some((e) => e.severity === 'error' && e.type === 'CompilerError' && e.message === 'Stack too deep')
		expect(calls).toBe(retry ? 2 : 1)
	})
})
it('a heterogeneous source batch reports exactly the distinct encountered extensions', () => {
	generate((int) => {
		const extensions = Array.from({ length: 1 + int(12) }, () => ['.sol', '.json', '.yul'][int(3)] as string)
		const paths = extensions.map((ext, i) => 'project.' + int(10) + '/src/Example.' + i + ext)
		const unique = Array.from(new Set(extensions))
		if (unique.length === 1) expect(validateFiles(paths, undefined, logger)).toEqual(paths)
		else
			expect(() => validateFiles(paths, undefined, logger)).toThrow(
				expect.objectContaining({ meta: { code: 'mixed_extensions', extensions: unique, filePaths: paths } }),
			)
	})
})
it('only a unique matching file resolves a name-only shadow request', () => {
	generate((int) => {
		const files = Array.from({ length: 1 + int(10) }, (_, i) => ({
			absolutePath: 'src/' + i + '.sol',
			vContracts: [{ name: int(3) === 0 ? 'Target' : 'Other' + i }],
		}))
		const matches = files.filter((f) => f.vContracts[0]?.name === 'Target')
		const lookup = () =>
			validateShadowOptions(files as unknown as SourceUnit[], { injectIntoContractName: 'Target' }, 'Solidity', logger)
		if (matches.length === 1) expect(lookup().injectIntoContractPath).toBe(matches[0]?.absolutePath)
		else
			expect(lookup).toThrow(
				expect.objectContaining({
					meta: expect.objectContaining({ code: matches.length ? 'ambiguous_contract_name' : 'contract_not_found' }),
				}),
			)
	})
})
it('nested optimizer overrides preserve unrelated settings and explicit false values', () => {
	generate((int) => {
		const enabled = Boolean(int(2)),
			stackAllocation = Boolean(int(2)),
			runs = int(500)
		const base = {
			optimizer: { enabled, runs, details: { yul: true, yulDetails: { stackAllocation, optimizerSteps: 'u' } } },
		}
		const override = { optimizer: { details: { yulDetails: { stackAllocation: !stackAllocation } } } }
		expect(mergeOptions(base, override).optimizer).toEqual({
			enabled,
			runs,
			details: { yul: true, yulDetails: { stackAllocation: !stackAllocation, optimizerSteps: 'u' } },
		})
		expect(base.optimizer.details.yulDetails.stackAllocation).toBe(stackAllocation)
	})
})
it('real compilation retains generated event widths, indexed flags and declaration order', () => {
	generate((int) => {
		const inputs = Array.from({ length: 1 + int(6) }, (_, i) => ({
			name: 'arg' + i,
			type: 'uint' + 8 * (1 + int(32)),
			indexed: i < 3 && Boolean(int(2)),
		}))
		const args = inputs.map((p) => p.type + (p.indexed ? ' indexed ' : ' ') + p.name).join(',')
		const content =
			'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract Entry { event Updated(' + args + '); }'
		const { output } = compileEntry(solc as unknown as Solc, { 'Entry.sol': { content } }, false, false)
		expect(output.contracts?.['Entry.sol']?.['Entry']?.abi).toEqual([
			{
				name: 'Updated',
				type: 'event',
				anonymous: false,
				inputs: inputs.map((p) => ({ ...p, internalType: p.type })),
			},
		])
	})
})
