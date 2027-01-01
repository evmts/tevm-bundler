import { existsSync, mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { requirejsFileAccessObject } from './requirejsFileAccessObject.js'

describe('requirejsFileAccessObject', () => {
	it('should export an object with required methods', () => {
		expect(requirejsFileAccessObject).toBeDefined()
		expect(typeof requirejsFileAccessObject).toBe('object')
	})

	it('should have existsSync method', () => {
		expect(requirejsFileAccessObject.existsSync).toBeDefined()
		expect(typeof requirejsFileAccessObject.existsSync).toBe('function')
		expect(requirejsFileAccessObject.existsSync).toBe(existsSync)
	})

	it('should have exists method', () => {
		expect(requirejsFileAccessObject.exists).toBeDefined()
		expect(typeof requirejsFileAccessObject.exists).toBe('function')
	})

	it('should have readFile method', () => {
		expect(requirejsFileAccessObject.readFile).toBeDefined()
		expect(typeof requirejsFileAccessObject.readFile).toBe('function')
	})

	it('should have readFileSync method', () => {
		expect(requirejsFileAccessObject.readFileSync).toBeDefined()
		expect(typeof requirejsFileAccessObject.readFileSync).toBe('function')
	})

	it('should have writeFileSync method', () => {
		expect(requirejsFileAccessObject.writeFileSync).toBeDefined()
		expect(typeof requirejsFileAccessObject.writeFileSync).toBe('function')
	})

	it('should have statSync method', () => {
		expect(requirejsFileAccessObject.statSync).toBeDefined()
		expect(typeof requirejsFileAccessObject.statSync).toBe('function')
	})

	it('should have stat method', () => {
		expect(requirejsFileAccessObject.stat).toBeDefined()
		expect(typeof requirejsFileAccessObject.stat).toBe('function')
	})

	it('should have mkdirSync method', () => {
		expect(requirejsFileAccessObject.mkdirSync).toBeDefined()
		expect(typeof requirejsFileAccessObject.mkdirSync).toBe('function')
	})

	it('should have mkdir method', () => {
		expect(requirejsFileAccessObject.mkdir).toBeDefined()
		expect(typeof requirejsFileAccessObject.mkdir).toBe('function')
	})

	it('should have writeFile method', () => {
		expect(requirejsFileAccessObject.writeFile).toBeDefined()
		expect(typeof requirejsFileAccessObject.writeFile).toBe('function')
	})

	it('should check if package.json exists', () => {
		const exists = requirejsFileAccessObject.existsSync('./package.json')
		expect(exists).toBe(true)
	})

	it('should check if non-existent file does not exist', () => {
		const exists = requirejsFileAccessObject.existsSync('./non-existent-file-xyz.sol')
		expect(exists).toBe(false)
	})

	it('should check file existence asynchronously', async () => {
		const exists = await requirejsFileAccessObject.exists('./package.json')
		expect(exists).toBe(true)
	})

	it('should return false for non-existent file asynchronously', async () => {
		const exists = await requirejsFileAccessObject.exists('./non-existent-file-xyz.sol')
		expect(exists).toBe(false)
	})

	// Invalid lead, ASCII with NUL, BOM, and the two halves of the UTF-8 encoding of 🌱.
	const chunks = ['c0', '4100', 'efbbbf', 'f09f', '8cb1']
	it.each(chunks)('decodes every three-fragment sidecar record starting with hex "%s"', async (first) => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'tevm-amd-chunks-'))
		const file = join(dir.path, 'Counter.sol.js')
		const fs = requirejsFileAccessObject
		const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
		const records = chunks.flatMap((middle) => chunks.map((last) => first + middle + last))
		// Batch the 25 records per file. LF cannot continue a UTF-8 sequence or occur inside a record.
		const hex = records.join('0a')
		const expected = records.map((record) => decoder.decode(Buffer.from(record, 'hex')))
		await fs.writeFile(file, Buffer.from(hex, 'hex'))
		expect(fs.readFileSync(file, 'utf8').split('\n')).toEqual(expected)
		expect((await fs.readFile(file, 'utf8')).split('\n')).toEqual(expected)
		expect(await fs.readFile(file, 'hex')).toBe(hex)
	})

	it('joins split UTF-8 bytes on reread but encodes split surrogate halves at each text write', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'tevm-amd-text-'))
		const file = join(dir.path, 'Counter.sol.js')
		const fs = requirejsFileAccessObject
		await fs.writeFile(file, Buffer.from([0xf0, 0x9f]))
		expect(await fs.readFile(file, 'utf8')).toBe('\uFFFD')
		await fs.writeFile(file, Buffer.from([0x8c, 0xb1]), { flag: 'a' })
		expect(await fs.readFile(file, 'utf8')).toBe('🌱')
		expect(fs.readFileSync(file, 'hex')).toBe('f09f8cb1')

		fs.writeFileSync(file, '\ud83c')
		await fs.writeFile(file, '\udf31', { flag: 'a' })
		expect(await fs.readFile(file, 'hex')).toBe('efbfbdefbfbd')
		expect(fs.readFileSync(file, 'utf8')).toBe('\uFFFD\uFFFD')
	})
})
