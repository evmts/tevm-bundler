import { describe, expect, it, vi } from 'vitest'
import { getCacheEntryDir } from './getCacheEntryDir.js'

// Run the real mapping with Windows path rules on any host.
vi.mock('node:path', async (importOriginal) => {
	const { win32 } = await importOriginal<typeof import('node:path')>()
	return { ...win32, default: win32 }
})

describe('getCacheEntryDir on Windows', () => {
	const externalRoot = 'C:\\app\\.tevm\\__external__'
	const entryDir = (id: string) => getCacheEntryDir(id, 'C:\\app', '.tevm')

	it('keeps modules on different drives apart', () => {
		expect(entryDir('D:\\lib\\Token.sol')).toBe(`${externalRoot}\\D\\lib\\Token.sol`)
		expect(entryDir('E:\\lib\\Token.sol')).toBe(`${externalRoot}\\E\\lib\\Token.sol`)
	})

	it('keeps a drive apart from a UNC host with the same name', () => {
		expect(entryDir('\\\\D\\lib\\Token.sol')).toBe(`${externalRoot}\\unc\\D\\lib\\Token.sol`)
	})

	it('ignores drive letter case', () => {
		expect(entryDir('d:\\lib\\Token.sol')).toBe(entryDir('D:\\lib\\Token.sol'))
	})

	it('leaves modules inside the project unprefixed', () => {
		expect(entryDir('C:\\app\\contracts\\Token.sol')).toBe('C:\\app\\.tevm\\contracts\\Token.sol')
	})
})
