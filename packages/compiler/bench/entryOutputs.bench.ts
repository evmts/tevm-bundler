import type { Solc } from '@tevm/solc'
import solc from 'solc'
import { bench, describe } from 'vitest'
import { compileEntry, createSolcInput } from '../src/compiler/createSolcInput.js'

const options = { time: 400, warmupTime: 100, warmupIterations: 2, throws: true }
const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const sources = {
	'Base.sol': { content: header + 'contract Base { uint public counter; }' },
	'Main.sol': {
		content:
			header +
			'import "./Base.sol"; contract Main is Base { event Changed(uint value); function next() external { ++counter; emit Changed(counter); } }',
	},
}
const compiler = solc as unknown as Solc
const interfaces = Object.fromEntries(
	Array.from({ length: 64 }, (_, i) => [
		'I' + i + '.sol',
		{ content: header + 'interface I' + i + ' { function read() external view returns(uint); }' },
	]),
)
const error = { severity: 'error', type: 'CompilerError', message: 'Stack too deep' }
const fallback = {
	compile: (input: string) => (input.includes('evm.bytecode.sourceMap') ? { errors: [error] } : { sources: {} }),
} as unknown as Solc

describe('entry compilation', () => {
	bench(
		'prepare standard JSON for a large interface collection',
		() => {
			const input = createSolcInput(interfaces, true, false)
			if (!JSON.stringify(input).includes('I63.sol')) throw new Error('incomplete request')
		},
		options,
	)
	bench(
		'compile ABI and documentation with an inherited getter',
		() => {
			const { output } = compileEntry(compiler, sources, false, false)
			if (!output.contracts?.['Main.sol']?.['Main']?.abi.length) throw new Error('missing ABI')
		},
		options,
	)
	bench(
		'compile source maps and ASTs without requesting bytecode objects',
		() => {
			const { output } = compileEntry(compiler, sources, true, false)
			if (!output.sources?.['Main.sol']?.ast || !output.contracts?.['Main.sol']?.['Main']?.evm?.bytecode?.sourceMap)
				throw new Error('missing source mapping')
		},
		options,
	)
	bench(
		'generate runtime and creation objects without source maps',
		() => {
			const { output } = compileEntry(compiler, sources, false, true)
			const evm = output.contracts?.['Main.sol']?.['Main']?.evm
			if (!evm?.bytecode?.object || !evm.deployedBytecode?.object) throw new Error('missing code')
		},
		options,
	)
	bench(
		'compile many independent interfaces in one standard JSON call',
		() => {
			const { output } = compileEntry(compiler, interfaces, false, false)
			if (Object.keys(output.contracts ?? {}).length !== 64) throw new Error('incomplete interface compilation')
		},
		options,
	)
	bench(
		'optional source-map retry overhead with a simulated backend',
		() => {
			const { output } = compileEntry(fallback, interfaces, true, false)
			if (output.errors || !output.sources) throw new Error('retry failed')
		},
		options,
	)
})
