import { mkdtempDisposableSync, unlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'

it('opens a fresh Bun file handle through the shipped export after each edit', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'bun-export-'))
	const shim = join(dir.path, 'fixture.cjs')
	const source = join(dir.path, 'Notes.sol')
	// Exercise the real CommonJS lookup in bunFile.js. Only the Bun runtime is substituted.
	writeFileSync(
		shim,
		`const fs = require('node:fs')
exports.file = path => {
	const present = fs.existsSync(path)
	const text = present ? fs.readFileSync(path, 'utf8') : null
	return { exists: async () => present, text: async () => text }
}`,
	)
	const hook = registerHooks({
		resolve(id, context, next) {
			if (id === 'bun' && context.parentURL?.endsWith('/bunFile.js')) {
				return { shortCircuit: true, url: pathToFileURL(shim).href }
			}
			return next(id, context)
		},
	})
	try {
		const { bunFileAccesObject: files } = await import('./bunFileAccessObject.js')
		expect(await files.exists(source)).toBe(false)
		files.writeFileSync(source, 'contract First {}')
		expect(await files.exists(source)).toBe(true)
		expect(await files.readFile(source, 'utf8')).toBe('contract First {}')
		await files.writeFile(source, '// 你好\ncontract Second {}')
		expect(await files.readFile(source, 'utf8')).toBe('// 你好\ncontract Second {}')
		unlinkSync(source)
		expect(await files.exists(source)).toBe(false)
	} finally {
		hook.deregister()
	}
})
