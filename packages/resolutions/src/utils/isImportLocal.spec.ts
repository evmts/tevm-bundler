import { describe, expect, it } from 'vitest'
import { isImportLocal } from './isImportLocal.js'

describe(isImportLocal.name, () => {
	it.each(['../A.sol', '.\\A.sol', '..\\A.sol'])('recognizes %s as relative', (path) => {
		expect(isImportLocal(path)).toBe(true)
	})
	it.each(['.deps/A.sol', '..pkg/A.sol', '.../A.sol'])('treats %s as a direct import', (path) => {
		expect(isImportLocal(path)).toBe(false)
	})
	it('should return true if import path starts with ./', () => {
		const importPath = './MyContract.sol'
		expect(isImportLocal(importPath)).toBe(true)
	})

	it('should return false if import path does not start with a dot', () => {
		const importPath = 'MyContract.sol'
		expect(isImportLocal(importPath)).toBe(false)
	})
})
