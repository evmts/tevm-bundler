import * as fs from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { fixture, replace, timestamp } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

const text = (path: string) => fs.readFileSync(path, 'utf8')

it('both writers produce identical artifact and metadata bytes', async () => {
	const data = w.build()
	const path = w.cache.writeArtifactsSync(w.entry, data, 'builder')
	const previous = [text(path), text(w.metadata)]
	expect(await w.cache.writeArtifacts(w.entry, data, 'builder')).toBe(path)
	expect([text(path), text(w.metadata)]).toEqual(previous)
})

it('the persisted artifact file contains compiler output only', async () => {
	const data = w.build()
	await w.cache.writeArtifacts(w.entry, data, 'build-v1')
	expect(JSON.parse(text(w.artifact))).toStrictEqual(data)
	expect(text(w.artifact)).not.toContain('build-v1')
})

it('metadata tracks byte sizes instead of character counts for Unicode imports', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	const raw = text(w.leaf)
	expect(Buffer.byteLength(raw)).toBeGreaterThan(raw.length)
	expect(w.info().files[w.leaf]).toMatchObject({ size: Buffer.byteLength(raw), mtimeMs: timestamp * 1000 })
})

it('source records reflect individual modification times', async () => {
	fs.utimesSync(w.dep, timestamp + 17, timestamp + 17)
	await w.cache.writeArtifacts(w.entry, w.build())
	expect(w.paths.map((path) => w.info().files[path]?.mtimeMs)).toEqual(
		[timestamp, timestamp + 17, timestamp].map((n) => n * 1000),
	)
})

it('absolute entry metadata does not require a project marker', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	expect(w.info()).not.toHaveProperty('projectRoot')
	expect(Object.keys(w.info().files)).toEqual(w.paths)
})

it('relative entry metadata records the project even for a nested source', async () => {
	await w.cache.writeArtifacts('contracts/Box.sol', w.build())
	expect(w.info().projectRoot).toBe(w.root)
})

it('an unspecified configuration is omitted rather than persisted as null', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	expect(w.info()).not.toHaveProperty('compileFingerprint')
})

it('configuration labels containing whitespace and Unicode are preserved literally', async () => {
	const label = ' release: α\n'
	const data = w.build()
	await w.cache.writeArtifacts(w.entry, data, label)
	expect(w.info().compileFingerprint).toBe(label)
	expect(w.cache.readArtifactsSync(w.entry, label)).toStrictEqual(data)
	expect(w.cache.readArtifactsSync(w.entry, label.trim())).toBeUndefined()
})

it('module records without compiler source entries do not add dependencies', async () => {
	const data = w.build()
	const extra = join(w.root, 'Unused.sol')
	data.modules[extra] = { id: extra, code: null, rawCode: null, importedIds: [] }
	w.cache.writeArtifactsSync(w.entry, data)
	expect(w.info().files).not.toHaveProperty(extra)
	expect(await w.cache.readArtifacts(w.entry)).toEqual(data)
})

it('a compiler source missing its module record falls back to file statistics', async () => {
	const data = w.build()
	delete data.modules[w.dep]
	await w.cache.writeArtifacts(w.entry, data)
	expect(w.info().files[w.dep]).toStrictEqual({ size: fs.statSync(w.dep).size, mtimeMs: timestamp * 1000 })
	expect(w.cache.readArtifactsSync(w.entry)).toStrictEqual(data)
})

it('an empty raw source is recorded as available content', async () => {
	replace(w.leaf, '')
	const data = w.build()
	w.cache.writeArtifactsSync(w.entry, data)
	expect(w.info().files[w.leaf]).toMatchObject({ size: 0, contentHash: expect.any(String) })
	expect(await w.cache.readArtifacts(w.entry)).toEqual(data)
})

it('a null raw source stays null and omits content validation for that record', async () => {
	const data = w.build()
	data.modules[w.leaf]!.rawCode = null
	await w.cache.writeArtifacts(w.entry, data)
	expect(w.info().files[w.leaf]).not.toHaveProperty('contentHash')
	expect(w.cache.readArtifactsSync(w.entry)?.modules[w.leaf]?.rawCode).toBeNull()
})

it('a source edit between compilation and publication is detected on first read', async () => {
	const data = w.build()
	replace(w.dep, 'contract Rebuilt {}')
	await w.cache.writeArtifacts(w.entry, data)
	expect(await w.both()).toEqual([undefined, undefined])
})

it('the writer snapshots nested compiler data independently of later caller edits', async () => {
	const data = w.build()
	const expected = structuredClone(data)
	w.cache.writeArtifactsSync(w.entry, data)
	data.modules[w.entry]!.importedIds.length = 0
	data.artifacts['Box']!.userdoc.notice = 'edited'
	expect(await w.cache.readArtifacts(w.entry)).toStrictEqual(expected)
})

it('mutating one cache hit cannot alter a later result', async () => {
	const data = w.build()
	await w.cache.writeArtifacts(w.entry, data)
	const hit = w.cache.readArtifactsSync(w.entry)!
	hit.modules[w.entry]!.importedIds.push('added')
	hit.artifacts['Box']!.evm.bytecode.object = 'changed'
	expect(await w.cache.readArtifacts(w.entry)).toStrictEqual(data)
})

it('a multi-contract output preserves independently named ABI and bytecode records', async () => {
	const data = w.build()
	data.artifacts['Base'] = { ...structuredClone(data.artifacts['Box']!), contractName: 'Base', abi: [] }
	data.artifacts['Base'].evm.bytecode.object = '000001'
	await w.cache.writeArtifacts(w.entry, data)
	expect(w.cache.readArtifactsSync(w.entry)?.artifacts).toStrictEqual(data.artifacts)
})

it('raw, transformed and compiler input text survive distinct representations', async () => {
	const data = w.build()
	const raw = text(w.entry)
	const code = raw.replace('./Base.sol', w.dep)
	w.cache.writeArtifactsSync(w.entry, data)
	const hit = await w.cache.readArtifacts(w.entry)
	expect(hit?.modules[w.entry]).toEqual({ id: w.entry, rawCode: raw, code, importedIds: [w.dep] })
	expect(hit?.solcInput?.sources[w.entry]).toEqual({ content: code })
})

it('documents containing quotes, newlines and Unicode survive the JSON boundary', async () => {
	const notice = 'Amount "quoted"\r\nµ 😀'
	await w.cache.writeArtifacts(w.entry, w.build(notice))
	expect(w.cache.readArtifactsSync(w.entry)?.artifacts['Box']?.userdoc.notice).toBe(notice)
})

it('compiler output can omit optional ASTs or explicitly supply an empty AST map', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	expect(await w.cache.readArtifacts(w.entry)).not.toHaveProperty('asts')
	await w.cache.writeArtifacts(w.entry, { ...w.build(), asts: {} })
	expect(w.cache.readArtifactsSync(w.entry)?.asts).toEqual({})
})

it('overwriting a build removes source records absent from the new compiler input', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	replace(w.entry, 'contract Box {}')
	const next = w.build('standalone', [w.entry])
	await w.cache.writeArtifacts(w.entry, next)
	fs.unlinkSync(w.dep)
	expect(Object.keys(w.info().files)).toEqual([w.entry])
	expect(w.cache.readArtifactsSync(w.entry)).toStrictEqual(next)
})

it('an added dependency begins invalidating an existing entry on its next build', async () => {
	const extra = join(w.root, 'Rates.sol')
	replace(extra, 'library Rates {}')
	await w.cache.writeArtifacts(w.entry, w.build())
	w.cache.writeArtifactsSync(w.entry, w.build('extended', [...w.paths, extra]))
	expect(w.info().files[extra]).toBeDefined()
	replace(extra, 'library Other {}')
	expect(await w.both()).toEqual([undefined, undefined])
})

it('a smaller replacement removes stale bytes from both persisted files', async () => {
	await w.cache.writeArtifacts(w.entry, w.build('x'.repeat(5000)), 'config'.repeat(100))
	const before = [w.artifact, w.metadata].map((p) => fs.statSync(p).size)
	const data = w.build('short')
	w.cache.writeArtifactsSync(w.entry, data)
	expect(fs.statSync(w.artifact).size).toBeLessThan(before[0]!)
	expect(fs.statSync(w.metadata).size).toBeLessThan(before[1]!)
	expect(await w.cache.readArtifacts(w.entry)).toEqual(data)
})

it('cold writes create exactly one final metadata and artifact file', async () => {
	await w.cache.writeArtifacts(w.entry, w.build())
	expect(fs.readdirSync(w.dir).sort()).toEqual(['artifacts.json', 'metadata.json'])
})

it('cache roots in one project keep independent build results', async () => {
	const first = w.build('first'),
		second = w.build('second')
	w.cache.writeArtifactsSync(w.entry, first)
	await w.open(undefined, '.other').writeArtifacts(w.entry, second)
	expect(await w.cache.readArtifacts(w.entry)).toEqual(first)
	expect(w.open(undefined, '.other').readArtifactsSync(w.entry)).toEqual(second)
})

it('an absolute lookup can reuse a relative build tracking that exact source', async () => {
	const data = w.build()
	await w.cache.writeArtifacts('contracts/Box.sol', data)
	expect(w.cache.readArtifactsSync(w.entry)).toStrictEqual(data)
})
