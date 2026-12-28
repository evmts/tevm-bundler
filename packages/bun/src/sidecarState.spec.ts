import { succeed } from 'effect/Effect'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bunPluginTevm, bunFileAccesObject as fs } from './index.js'
import { type Hooks, install } from './testing-utils.hooks.js'
import { calls, compile, contents, file, probes, reads, reset } from './testing-utils.inventory.js'

vi.mock('./bunFile.js', () => ({ file: (path: string) => file(path) }))
vi.mock('@tevm/base-bundler', () => ({ bundler: () => ({ resolveEsmModule: compile }) }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('@tevm/config', () => ({ loadConfig: () => succeed({ cacheDir: 'cache' }), defaultConfig: {} }))
vi.mock('@tevm/solc', () => ({ createSolc: vi.fn() }))

const id = 'Page.sol'
const script = 'Page.s.sol'
let host: Hooks
beforeEach(async () => {
	reset()
	host = await install(bunPluginTevm({}))
})
afterEach(() => {
	vi.restoreAllMocks()
})
it('declarations and their source maps are never treated as runtime code', async () => {
	contents.set(`${id}.d.ts`, 'types').set(`${id}.d.ts.map`, 'map')
	expect(await host.load(id)).toEqual({ contents: 'plain', watchFiles: [id] })
	expect(reads).toEqual([])
	expect(calls).toEqual([[id, false]])
})
it('the runtime inventory excludes JSX, TypeScript declarations and JSON artifacts', async () => {
	for (const suffix of ['.tsx', '.jsx', '.json', '.mts', '.cts']) contents.set(id + suffix, 'not selected')
	expect((await host.load(id)).contents).toBe('plain')
	expect(probes).toEqual([`${id}.ts`, `${id}.js`, `${id}.mjs`, `${id}.cjs`])
})
it('an empty runtime is returned as a valid override', async () => {
	contents.set(`${id}.js`, '')
	expect(await host.load(id)).toStrictEqual({ contents: '', loader: 'js', watchFiles: [`${id}.js`] })
	expect(calls).toEqual([])
})
it('a CommonJS sidecar is passed unchanged to the javascript loader', async () => {
	const code = 'module.exports = { label: "封面" }\r\n'
	contents.set(`${id}.cjs`, code)
	expect(await host.load(id)).toStrictEqual({ contents: code, loader: 'js', watchFiles: [`${id}.cjs`] })
})
it('a sidecar bypasses script compilation and bytecode generation', async () => {
	contents.set(`${script}.ts`, 'export const x:number=1')
	expect(await host.load(script)).toStrictEqual({
		contents: 'export const x:number=1',
		loader: 'ts',
		watchFiles: [`${script}.ts`],
	})
	expect(calls).toEqual([])
})
it('a plain source sidecar does not suppress compilation of a script with the same stem', async () => {
	contents.set(`${id}.ts`, 'plain only')
	expect((await host.load(script)).contents).toBe('script')
	expect(calls).toEqual([[script, true]])
})
it('a source name containing dots and spaces keeps its exact spelling during lookup', async () => {
	const source = 'Gallery β/View.2026.sol'
	contents.set(`${source}.mjs`, 'preview')
	expect(await host.load(source)).toEqual({ contents: 'preview', loader: 'js', watchFiles: [`${source}.mjs`] })
	expect(reads).toEqual([`${source}.mjs`])
})
it('a directory-local sidecar cannot replace an identically named source in another package', async () => {
	contents.set(`left/${id}.ts`, 'left')
	const other = `right/${id}`
	expect(await host.load(other)).toEqual({ contents: 'plain', watchFiles: [other] })
})
it('a dependency sidecar is itself watched even when compiled dependency graph entries would be omitted', async () => {
	const source = 'node_modules/ui/Page.sol'
	contents.set(`${source}.js`, 'ui')
	expect((await host.load(source)).watchFiles).toEqual([`${source}.js`])
})
it('the next request sees an edited sidecar without re-registration', async () => {
	contents.set(`${id}.js`, 'v1')
	const first = await host.load(id)
	contents.set(`${id}.js`, 'v2')
	expect((await host.load(id)).contents).toBe('v2')
	expect(first.contents).toBe('v1')
	expect(reads).toEqual([`${id}.js`, `${id}.js`])
})
it('installing the first override replaces compiler output and its source watch', async () => {
	expect((await host.load(id)).watchFiles).toEqual([id])
	contents.set(`${id}.js`, 'new')
	expect(await host.load(id)).toEqual({ contents: 'new', watchFiles: [`${id}.js`], loader: 'js' })
	expect(calls).toHaveLength(1)
})
it('adding TypeScript changes both the selected file and its loader', async () => {
	contents.set(`${id}.cjs`, 'fallback')
	expect((await host.load(id)).loader).toBe('js')
	contents.set(`${id}.ts`, 'typed')
	expect(await host.load(id)).toEqual({ contents: 'typed', loader: 'ts', watchFiles: [`${id}.ts`] })
})
it('removing an override promotes the next available module', async () => {
	contents.set(`${id}.js`, 'first').set(`${id}.mjs`, 'second')
	await host.load(id)
	contents.delete(`${id}.js`)
	expect(await host.load(id)).toEqual({ contents: 'second', loader: 'js', watchFiles: [`${id}.mjs`] })
	expect(calls).toEqual([])
})
it('removing the final script override restores bytecode compilation even with a declaration', async () => {
	contents.set(`${script}.ts`, 'manual').set(`${script}.d.ts`, 'types')
	await host.load(script)
	contents.delete(`${script}.ts`)
	expect(await host.load(script)).toEqual({ contents: 'script', watchFiles: [script] })
	expect(calls).toEqual([[script, true]])
})
it('editing a lower-ranked override does not cause it to be read', async () => {
	contents.set(`${id}.mjs`, 'low').set(`${id}.ts`, 'top')
	await host.load(id)
	contents.set(`${id}.mjs`, 'updated')
	expect((await host.load(id)).contents).toBe('top')
	expect(reads).toEqual([`${id}.ts`, `${id}.ts`])
})
it('a sidecar load forwards the exact selected filename and UTF-8 encoding', async () => {
	contents.set(`${id}.cjs`, 'common')
	const read = vi.spyOn(fs, 'readFile')
	await host.load(id)
	expect(read).toHaveBeenCalledExactlyOnceWith(`${id}.cjs`, 'utf8')
})
it('a failed inventory check rejects before reading or compiling', async () => {
	const issue = new Error('inventory unavailable')
	vi.spyOn(fs, 'exists').mockRejectedValueOnce(issue)
	await expect(host.load(id)).rejects.toBe(issue)
	expect(calls).toEqual([])
	expect(reads).toEqual([])
})
it('a failed later probe is not silently ignored when an earlier runtime exists', async () => {
	contents.set(`${id}.ts`, 'ready')
	const issue = new Error('incomplete inventory')
	vi.spyOn(fs, 'exists').mockImplementation(async (path) => {
		if (path.endsWith('.cjs')) throw issue
		return contents.has(path)
	})
	await expect(host.load(id)).rejects.toBe(issue)
	expect(reads).toEqual([])
})
it('transient existence failures can recover on the next load', async () => {
	vi.spyOn(fs, 'exists').mockRejectedValueOnce(new Error('offline'))
	await expect(host.load(id)).rejects.toThrow('offline')
	contents.set(`${id}.mjs`, 'recovered')
	expect((await host.load(id)).contents).toBe('recovered')
})
it('a failed selected runtime read does not compile or fall back to a shadowed file', async () => {
	contents.set(`${id}.ts`, 'first').set(`${id}.js`, 'second')
	const issue = new Error('read failed')
	const read = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(issue)
	await expect(host.load(id)).rejects.toBe(issue)
	expect(read).toHaveBeenCalledExactlyOnceWith(`${id}.ts`, 'utf8')
	expect(calls).toHaveLength(0)
})
it('a disappeared file is re-probed on retry after a failed read', async () => {
	contents.set(`${id}.ts`, 'first').set(`${id}.js`, 'second')
	vi.spyOn(fs, 'readFile').mockRejectedValueOnce(new Error('removed'))
	await expect(host.load(id)).rejects.toThrow('removed')
	contents.delete(`${id}.ts`)
	expect((await host.load(id)).contents).toBe('second')
})
it('all four existence probes begin before any one of them needs to complete', async () => {
	let finish!: (flag: boolean) => void
	const gate = new Promise<boolean>((done) => {
		finish = done
	})
	const probe = vi.spyOn(fs, 'exists').mockReturnValue(gate)
	const pending = host.load(id)
	const count = probe.mock.calls.length
	finish(false)
	await pending
	expect(count).toBe(4)
})
it('a late TypeScript hit wins even when the other sidecar probes finish first', async () => {
	let finish!: (flag: boolean) => void
	const gate = new Promise<boolean>((done) => {
		finish = done
	})
	contents.set(`${id}.ts`, 'delayed').set(`${id}.js`, 'fast')
	vi.spyOn(fs, 'exists').mockImplementation((path) =>
		path === `${id}.ts` ? gate : Promise.resolve(contents.has(path)),
	)
	const pending = host.load(id)
	await Promise.resolve()
	finish(true)
	expect((await pending).contents).toBe('delayed')
	expect(reads).toEqual([`${id}.ts`])
})
it('a slow sidecar read does not delay a separate compiler-backed entry', async () => {
	let finish!: (code: string) => void
	const gate = new Promise<string>((done) => {
		finish = done
	})
	contents.set(`${id}.ts`, 'pending')
	vi.spyOn(fs, 'readFile').mockReturnValueOnce(gate)
	const pending = host.load(id)
	const other = await host.load(script)
	finish('complete')
	expect(other.contents).toBe('script')
	expect((await pending).contents).toBe('complete')
})
it('simultaneous requests for different loaders return independent watch arrays', async () => {
	contents.set(`${id}.mjs`, 'regular').set(`${script}.ts`, 'scripted')
	const [a, b] = await Promise.all([host.load(id), host.load(script)])
	expect(a).toEqual({ contents: 'regular', loader: 'js', watchFiles: [`${id}.mjs`] })
	expect(b).toEqual({ contents: 'scripted', loader: 'ts', watchFiles: [`${script}.ts`] })
})
