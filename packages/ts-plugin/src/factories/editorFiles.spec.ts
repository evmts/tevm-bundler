import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript/lib/tsserverlibrary.js'
import { describe, expect, it, vi } from 'vitest'
import { createFileAccessObject, createRealFileAccessObject } from './fileAccessObject.js'

const root = resolve('src/test/fixtures')
const file = 'Unsaved.sol'
const absolute = resolve(root, file)
const snapshot = ts.ScriptSnapshot.fromString

function workspace(overrides: Partial<ts.LanguageServiceHost> = {}) {
	const host = {
		getScriptSnapshot: () => snapshot('contract Original {}'),
		getScriptVersion: () => '1',
		...overrides,
	} as ts.LanguageServiceHost
	return createRealFileAccessObject(host, root)
}

describe('editor-backed cache timestamps', () => {
	it('can stat a document that has never been saved', () => {
		expect(workspace().statSync(absolute).mtimeMs).toBeTypeOf('number')
	})

	it('returns the same timestamp to synchronous and asynchronous clients', async () => {
		const fs = workspace()
		expect((await fs.stat(absolute)).mtimeMs).toBe(fs.statSync(absolute).mtimeMs)
	})

	it('changes on edits even if the script version is stale', () => {
		let text = 'contract A {}'
		const fs = workspace({ getScriptSnapshot: () => snapshot(text) })
		const first = fs.statSync(absolute)
		text = 'contract B {}'
		expect(fs.statSync(absolute).mtimeMs).not.toBe(first.mtimeMs)
	})

	it('invalidates a reopened document when only its version changes', async () => {
		let version = '1'
		const fs = workspace({ getScriptVersion: () => version })
		const first = await fs.stat(absolute)
		version = '2'
		expect((await fs.stat(absolute)).mtimeMs).not.toBe(first.mtimeMs)
	})

	it('recognizes an unsaved empty buffer as a snapshot', async () => {
		const fs = workspace({ getScriptSnapshot: () => snapshot('') })
		expect((await fs.stat(absolute)).mtimeMs).toBeTypeOf('number')
	})

	it('tries the project-relative lookup before resolving a full path', () => {
		const getScriptSnapshot = vi.fn(() => snapshot('local'))
		workspace({ getScriptSnapshot }).statSync(file)
		expect(getScriptSnapshot.mock.calls).toEqual([[file]])
	})

	it('resolves a missing short name using the supplied project directory', () => {
		const fs = workspace({ getScriptSnapshot: (name) => (name === absolute ? snapshot('full') : undefined) })
		expect(fs.statSync(file).mtimeMs).toBe(fs.statSync(absolute).mtimeMs)
	})

	it('can recover a snapshot when a host rejects relative names', async () => {
		const fs = workspace({
			getScriptSnapshot: (name) => {
				if (name !== absolute) throw new Error('absolute names only')
				return snapshot('full')
			},
		})
		expect((await fs.stat(file)).mtimeMs).toBe(fs.statSync(absolute).mtimeMs)
	})

	it('independently retries version lookup with an absolute name', () => {
		const getScriptVersion = vi.fn((name: string) => {
			if (name !== absolute) throw new Error('not indexed')
			return '17'
		})
		const fs = workspace({ getScriptVersion })
		expect(fs.statSync(file).mtimeMs).toBe(workspace({ getScriptVersion: () => '17' }).statSync(file).mtimeMs)
		expect(getScriptVersion.mock.calls).toEqual([[file], [absolute]])
	})

	it('uses document content when no version can be read', () => {
		let text = 'a'
		const fs = workspace({
			getScriptVersion: () => {
				throw new Error('no version')
			},
			getScriptSnapshot: () => snapshot(text),
		})
		const before = fs.statSync(file)
		text = 'b'
		expect(fs.statSync(file).mtimeMs).not.toBe(before.mtimeMs)
	})

	it('keeps disk size and mode while overriding the modification time', async () => {
		const saved = resolve(root, 'HelloWorld.sol')
		const disk = statSync(saved)
		const virtual = await workspace().stat(saved)
		expect(virtual).toMatchObject({ size: disk.size, mode: disk.mode })
		expect(virtual.mtimeMs).not.toBe(disk.mtimeMs)
	})

	it('falls back to the disk timestamp when only a version exists', () => {
		const saved = resolve(root, 'HelloWorld.sol')
		const fs = workspace({ getScriptSnapshot: () => undefined })
		expect(fs.statSync(saved).mtimeMs).toBe(statSync(saved).mtimeMs)
	})

	it('falls back to normal file errors for a closed unsaved document', async () => {
		const fs = workspace({ getScriptSnapshot: () => undefined })
		await expect(fs.stat(absolute)).rejects.toMatchObject({ code: 'ENOENT' })
		expect(() => fs.statSync(absolute)).toThrow(/ENOENT/)
	})

	it('does not substitute an editor buffer for disk reads', () => {
		const saved = resolve(root, 'HelloWorld.sol')
		expect(workspace().readFileSync(saved, 'utf8')).toBe(ts.sys.readFile(saved))
	})
})

describe('host file adapter', () => {
	it('accepts an empty file in both read APIs', async () => {
		const fs = createFileAccessObject({ readFile: () => '' } as unknown as ts.LanguageServiceHost)
		expect(fs.readFileSync(file, 'utf8')).toBe('')
		expect(await fs.readFile(file, 'utf8')).toBe('')
	})

	it('reports missing write support with the requested path', () => {
		const fs = createFileAccessObject({} as ts.LanguageServiceHost)
		expect(() => fs.writeFileSync(file, '')).toThrow('host cannot write file ' + file)
	})

	it('passes a write failure back to the caller', () => {
		const error = new Error('document closed')
		const fs = createFileAccessObject({
			writeFile: () => {
				throw error
			},
		} as unknown as ts.LanguageServiceHost)
		expect(() => fs.writeFileSync(file, 'draft')).toThrow(error)
	})

	it('preserves the host receiver across read and existence checks', async () => {
		const host = {
			name: file,
			fileExists(path: string) {
				return path === this.name
			},
			readFile() {
				return this.name
			},
		}
		const fs = createFileAccessObject(host as unknown as ts.LanguageServiceHost)
		expect(await fs.exists(file)).toBe(true)
		expect(fs.readFileSync(file, 'utf8')).toBe(file)
	})

	it('observes writes on later reads without recreating the adapter', async () => {
		const docs = new Map<string, string>()
		const fs = createFileAccessObject({
			readFile: (name: string) => docs.get(name),
			writeFile: (name: string, text: string) => docs.set(name, text),
			fileExists: (name: string) => docs.has(name),
		} as unknown as ts.LanguageServiceHost)
		expect(fs.existsSync(file)).toBe(false)
		fs.writeFileSync(file, 'contract Box {}')
		expect(await fs.exists(file)).toBe(true)
		expect(await fs.readFile(file, 'utf8')).toBe('contract Box {}')
	})

	it('rejects asynchronous reads with the original host error', async () => {
		const cause = new Error('editor unavailable')
		const fs = createFileAccessObject({
			readFile: () => {
				throw cause
			},
		} as unknown as ts.LanguageServiceHost)
		await expect(fs.readFile(file, 'utf8')).rejects.toBe(cause)
	})
})
