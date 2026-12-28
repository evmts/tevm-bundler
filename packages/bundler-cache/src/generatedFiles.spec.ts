import * as fs from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { disk, fixture, replace } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

const moduleText = 'export const Box = {}\n'
const types = 'export declare const Box: {}\n'
const fail = () => {
	throw new Error('generated file unavailable')
}
const failAsync = async () => fail()

it('empty generated files are distinguishable from missing files', async () => {
	w.cache.writeDtsSync(w.entry, '')
	await w.cache.writeMjs(w.entry, '')
	expect(await w.cache.readDts(w.entry)).toBe('')
	expect(w.cache.readMjsSync(w.entry)).toBe('')
})

it('declaration files preserve BOM, non-ASCII comments and CRLF exactly', async () => {
	const text = `\uFEFF// café 😀\r\n${types}`
	const path = await w.cache.writeDts(w.entry, text)
	expect(fs.readFileSync(path)).toEqual(Buffer.from(text))
	expect(w.open().readDtsSync(w.entry)).toBe(text)
})

it('a shorter module overwrite truncates all previous bytes', async () => {
	w.cache.writeMjsSync(w.entry, moduleText.repeat(100))
	const path = await w.cache.writeMjs(w.entry, moduleText)
	expect(fs.statSync(path).size).toBe(Buffer.byteLength(moduleText))
	expect(w.cache.readMjsSync(w.entry)).toBe(moduleText)
})

it('the same basename in different source folders receives independent declarations', async () => {
	const other = join(w.root, 'interfaces', 'Box.sol')
	w.cache.writeDtsSync(w.entry, types)
	await w.cache.writeDts(other, 'interface Box {}')
	expect(w.cache.readDtsSync(other)).toBe('interface Box {}')
	expect(await w.cache.readDts(w.entry)).toBe(types)
})

it('parallel declaration and module writes can create a shared parent', async () => {
	const paths = await Promise.all([w.cache.writeDts(w.entry, types), w.cache.writeMjs(w.entry, moduleText)])
	expect(paths).toEqual([join(w.dir, 'contract.d.ts'), join(w.dir, 'contract.mjs')])
	expect(w.cache.readDtsSync(w.entry)).toBe(types)
	expect(w.cache.readMjsSync(w.entry)).toBe(moduleText)
})

it('a declaration write never creates an artifact or module entry', async () => {
	await w.cache.writeDts(w.entry, types)
	expect(fs.readdirSync(w.dir)).toEqual(['contract.d.ts'])
	expect(w.cache.readMjsSync(w.entry)).toBeUndefined()
	expect(await w.cache.readArtifacts(w.entry)).toBeUndefined()
})

it('rebuilding artifacts preserves independently written generated files', async () => {
	w.cache.writeDtsSync(w.entry, types)
	w.cache.writeMjsSync(w.entry, moduleText)
	await w.cache.writeArtifacts(w.entry, w.build())
	w.cache.writeArtifactsSync(w.entry, w.build('next'))
	expect(await w.cache.readDts(w.entry)).toBe(types)
	expect(await w.cache.readMjs(w.entry)).toBe(moduleText)
})

it('rewriting side files does not change either member of the artifact pair', async () => {
	w.cache.writeArtifactsSync(w.entry, w.build())
	const pair = () => [w.artifact, w.metadata].map((p) => fs.readFileSync(p, 'utf8'))
	const before = pair()
	await w.cache.writeDts(w.entry, types)
	w.cache.writeMjsSync(w.entry, moduleText)
	expect(pair()).toEqual(before)
})

it('removing a module leaves declarations and validated artifacts intact', async () => {
	const data = w.build()
	w.cache.writeArtifactsSync(w.entry, data)
	w.cache.writeDtsSync(w.entry, types)
	fs.unlinkSync(await w.cache.writeMjs(w.entry, moduleText))
	expect(await w.cache.readMjs(w.entry)).toBeUndefined()
	expect(await w.cache.readDts(w.entry)).toBe(types)
	expect(await w.cache.readArtifacts(w.entry)).toEqual(data)
})

it('the generated text cache does not require a source file on disk', async () => {
	const id = 'virtual/Generated.sol'
	await w.cache.writeMjs(id, moduleText)
	expect(w.open().readMjsSync(id)).toBe(moduleText)
	expect(fs.existsSync(join(w.root, id))).toBe(false)
})

it('source edits are reflected by artifact validation independently of stored declaration text', async () => {
	await w.cache.writeArtifacts(w.entry, w.build())
	w.cache.writeDtsSync(w.entry, types)
	replace(w.entry, 'contract Next {}')
	expect(await w.cache.readArtifacts(w.entry)).toBeUndefined()
	expect(await w.cache.readDts(w.entry)).toBe(types)
})

it('absolute and relative spelling share the same generated file', async () => {
	w.cache.writeMjsSync(w.entry, moduleText)
	expect(await w.cache.readMjs('contracts/Box.sol')).toBe(moduleText)
	await w.cache.writeMjs('./contracts/Box.sol', 'export {}')
	expect(w.cache.readMjsSync(w.entry)).toBe('export {}')
})

it('an updated file from another instance is read on the next lookup', async () => {
	const reader = w.open()
	const path = w.cache.writeDtsSync(w.entry, types)
	expect(await reader.readDts(w.entry)).toBe(types)
	fs.writeFileSync(path, 'interface NewType {}')
	expect(reader.readDtsSync(w.entry)).toBe('interface NewType {}')
})

it('generated declarations support custom nested cache directories', async () => {
	const cache = w.open(disk, 'build/generated')
	const output = await cache.writeDts(w.entry, types)
	expect(output).toBe(join(w.root, 'build/generated/contracts/Box.sol/contract.d.ts'))
	expect(w.cache.readDtsSync(w.entry)).toBeUndefined()
})

it('generated writes do not use the artifact rename hooks', async () => {
	const client = w.open({ ...disk, renameSync: fail, rename: failAsync })
	client.writeDtsSync(w.entry, types)
	await client.writeMjs(w.entry, moduleText)
	expect(client.readDtsSync(w.entry)).toBe(types)
	expect(client.readMjsSync(w.entry)).toBe(moduleText)
})

it('a failing generated directory creation prevents even a direct file write', async () => {
	const client = w.open({ ...disk, mkdirSync: fail, mkdir: failAsync })
	expect(() => client.writeDtsSync(w.entry, types)).toThrow('generated file unavailable')
	await expect(client.writeMjs(w.entry, moduleText)).rejects.toThrow('generated file unavailable')
	expect(fs.existsSync(w.dir)).toBe(false)
})

it('a failed rewrite preserves prior module and declaration content', async () => {
	w.cache.writeMjsSync(w.entry, moduleText)
	w.cache.writeDtsSync(w.entry, types)
	const client = w.open({ ...disk, writeFileSync: fail, writeFile: failAsync })
	expect(() => client.writeMjsSync(w.entry, 'new')).toThrow('generated file unavailable')
	await expect(client.writeDts(w.entry, 'new')).rejects.toThrow('generated file unavailable')
	expect(await w.cache.readMjs(w.entry)).toBe(moduleText)
	expect(w.cache.readDtsSync(w.entry)).toBe(types)
})

it('failed existence checks do not silently convert storage errors to generated misses', async () => {
	const client = w.open({ ...disk, exists: failAsync, existsSync: fail })
	expect(() => client.readMjsSync(w.entry)).toThrow('generated file unavailable')
	await expect(client.readDts(w.entry)).rejects.toThrow('generated file unavailable')
})

it('generated read errors after a positive existence check propagate to consumers', async () => {
	w.cache.writeMjsSync(w.entry, moduleText)
	w.cache.writeDtsSync(w.entry, types)
	const client = w.open({ ...disk, readFileSync: fail, readFile: failAsync })
	expect(() => client.readDtsSync(w.entry)).toThrow('generated file unavailable')
	await expect(client.readMjs(w.entry)).rejects.toThrow('generated file unavailable')
})

it('a generated write resolves only after its asynchronous storage operation', async () => {
	let release!: () => void
	const gate = new Promise<void>((resolve) => {
		release = resolve
	})
	let started!: () => void
	const ready = new Promise<void>((resolve) => {
		started = resolve
	})
	const client = w.open({
		...disk,
		writeFile: async (path, data) => {
			started()
			await gate
			await fs.promises.writeFile(path, data)
		},
	})
	let settled = false
	const write = client.writeMjs(w.entry, moduleText).then((path) => {
		settled = true
		return path
	})
	await ready
	try {
		expect(settled).toBe(false)
		expect(w.cache.readMjsSync(w.entry)).toBeUndefined()
	} finally {
		release()
		await write
	}
	expect(w.cache.readMjsSync(w.entry)).toBe(moduleText)
})
