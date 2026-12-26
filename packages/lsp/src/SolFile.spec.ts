import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SolFile } from './SolFile.js'

const contract = (name: string, fn: string, imported = '') => `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
${imported && `import { Base } from "${imported}";`}
contract ${name} ${imported && 'is Base '}{ function ${fn}() public pure returns (uint256) { return 1; } }
`

describe('SolFile', () => {
	let root: string

	const write = (file: string, text: string) => {
		const fileName = path.join(root, file)
		mkdirSync(path.dirname(fileName), { recursive: true })
		writeFileSync(fileName, text)
		return fileName
	}
	const snapshot = (text: string) => ts.ScriptSnapshot.fromString(text)
	const open = (file: string, text: string) => new SolFile(write(file, text), snapshot(text))
	const textOf = (file: SolFile) => file.snapshot.getText(0, file.snapshot.getLength())

	beforeEach(() => {
		root = realpathSync(mkdtempSync(path.join(tmpdir(), 'tevm-lsp-')))
		for (const method of ['error', 'warn', 'log'] as const) {
			vi.spyOn(console, method).mockImplementation(() => {})
		}
	})

	afterEach(() => {
		vi.restoreAllMocks()
		rmSync(root, { recursive: true, force: true })
	})

	it.each([
		['remappings', { remappings: { '@shared/': 'vendor/shared/' } }, '@shared/Base.sol'],
		['libs', { libs: ['vendor'] }, 'shared/Base.sol'],
	])('applies relative %s of the project config to a contract in a subdirectory', (_, config, imported) => {
		write('tevm.config.json', JSON.stringify(config))
		write('vendor/shared/Base.sol', contract('Base', 'fromBase'))
		const file = open('src/tokens/Child.sol', contract('Child', 'fromChild', imported))

		expect(textOf(file)).toContain('fromBase')
		expect(textOf(file)).toContain('fromChild')
		expect(existsSync(path.join(root, '.tevm'))).toBe(true)
		expect(existsSync(path.join(root, 'src/tokens/.tevm'))).toBe(false)
	})

	it('uses the nearest config and skips a tsconfig.json without the Tevm plugin', () => {
		write('tevm.config.json', JSON.stringify({ cacheDir: '.outer' }))
		write('app/tevm.config.json', JSON.stringify({ cacheDir: '.inner' }))
		write('app/contracts/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true } }))
		const file = open('app/contracts/src/Nested.sol', contract('Nested', 'nested'))

		expect(textOf(file)).toContain('nested')
		expect(existsSync(path.join(root, 'app/.inner'))).toBe(true)
		expect(existsSync(path.join(root, '.outer'))).toBe(false)
	})

	it('uses the default config when no parent directory has one', () => {
		expect(textOf(open('src/Plain.sol', contract('Plain', 'plain')))).toContain('plain')
		expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('FailedToReadConfigError'))
	})

	it('keeps the last compiled view while an edit does not compile', () => {
		write('tevm.config.json', '{}')
		const text = contract('Counter', 'increment')
		const file = open('src/Counter.sol', text)
		const compiled = textOf(file)
		expect(compiled).toContain('increment')

		file.update(snapshot(text.replace('return 1;', 'return ')))
		expect(textOf(file)).toBe(compiled)
		expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Counter.sol'), expect.any(Error))

		file.update(snapshot(text.replace('increment', 'decrement')))
		expect(textOf(file)).toContain('decrement')
	})

	it('opens a contract with an invalid config and recovers once it is fixed', () => {
		const config = write('tevm.config.json', '{ "libs": 1 }')
		const text = contract('Configured', 'configured')
		const file = open('src/Configured.sol', text)
		expect(textOf(file)).toBe('')

		writeFileSync(config, '{}')
		file.update(snapshot(text))
		expect(textOf(file)).toContain('configured')
	})

	it('compiles an unsaved document from its in-memory snapshot', () => {
		const text = contract('Unsaved', 'unsaved')
		const file = new SolFile(path.join(root, 'src/Unsaved.sol'), snapshot(text))

		expect(textOf(file)).toContain('unsaved')
	})
})
