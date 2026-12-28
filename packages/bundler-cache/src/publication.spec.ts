import * as fs from 'node:fs'
import { dirname } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { disk, fixture } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

const fail = () => {
	throw new Error('storage offline')
}
const failAsync = async () => fail()
const old = () => {
	const data = w.build('old')
	w.cache.writeArtifactsSync(w.entry, data)
	return data
}
const direct = () => {
	const files = { ...disk }
	delete files.rename
	delete files.renameSync
	return files
}

it('sync publication renames sibling temporary files before metadata becomes visible', async () => {
	const published: string[] = []
	const client = w.open({
		...disk,
		renameSync: (from, to) => {
			expect(dirname(String(from))).toBe(w.dir)
			expect(String(from)).toMatch(/\.tmp$/)
			expect(fs.existsSync(from)).toBe(true)
			published.push(String(to))
			fs.renameSync(from, to)
		},
	})
	client.writeArtifactsSync(w.entry, w.build())
	expect(published).toEqual([w.artifact, w.metadata])
})

it('asynchronous publication awaits the artifact rename before starting metadata publication', async () => {
	const events: string[] = []
	const client = w.open({
		...disk,
		rename: async (from, to) => {
			events.push(`begin ${String(to)}`)
			await fs.promises.rename(from, to)
			events.push(`end ${String(to)}`)
		},
	})
	await client.writeArtifacts(w.entry, w.build())
	expect(events).toEqual([`begin ${w.artifact}`, `end ${w.artifact}`, `begin ${w.metadata}`, `end ${w.metadata}`])
})

it('readers see the old pair until the first rename and a miss between publications', async () => {
	const previous = old()
	const next = w.build('updated')
	const client = w.open({
		...disk,
		rename: async (from, to) => {
			const expected = String(to) === w.artifact ? previous : undefined
			expect(await w.both()).toEqual([expected, expected])
			await fs.promises.rename(from, to)
		},
	})
	await client.writeArtifacts(w.entry, next)
	expect(await w.both()).toEqual([next, next])
})

it('a first publication is invisible while only the artifact file has landed', async () => {
	const client = w.open({
		...disk,
		renameSync: (from, to) => {
			if (String(to) === w.metadata) {
				expect(fs.existsSync(w.artifact)).toBe(true)
				expect(w.cache.readArtifactsSync(w.entry)).toBeUndefined()
			}
			fs.renameSync(from, to)
		},
	})
	client.writeArtifactsSync(w.entry, w.build())
	expect(await w.cache.readArtifacts(w.entry)).toEqual(w.build())
})

it('a failed directory check does not create the cache root', async () => {
	const client = w.open({ ...disk, exists: failAsync, existsSync: fail })
	expect(() => client.writeArtifactsSync(w.entry, w.build())).toThrow('storage offline')
	await expect(client.writeArtifacts(w.entry, w.build())).rejects.toThrow('storage offline')
	expect(fs.existsSync(w.dir)).toBe(false)
})

it('directory creation errors propagate before publication', async () => {
	const client = w.open({ ...disk, mkdirSync: fail, mkdir: failAsync })
	expect(() => client.writeArtifactsSync(w.entry, w.build())).toThrow('storage offline')
	await expect(client.writeArtifacts(w.entry, w.build())).rejects.toThrow('storage offline')
	expect(fs.existsSync(w.artifact)).toBe(false)
})

it('a missing compiler input fails a cold write before any cache file appears', async () => {
	const data = w.build()
	fs.unlinkSync(w.dep)
	await expect(w.cache.writeArtifacts(w.entry, data)).rejects.toMatchObject({ code: 'ENOENT' })
	expect(fs.readdirSync(w.dir)).toEqual([])
})

it('an unstatable new dependency leaves the previous build usable', async () => {
	const previous = old()
	const next = w.build('next')
	next.solcInput!.sources[`${w.entry}.missing`] = { content: '' }
	expect(() => w.cache.writeArtifactsSync(w.entry, next)).toThrow()
	expect(await w.cache.readArtifacts(w.entry)).toStrictEqual(previous)
})

it('a failed first temporary write leaves a warm cache unchanged', async () => {
	const previous = old()
	const client = w.open({ ...disk, writeFile: failAsync, writeFileSync: fail })
	await expect(client.writeArtifacts(w.entry, w.build('later'))).rejects.toThrow('storage offline')
	expect(() => client.writeArtifactsSync(w.entry, w.build('later'))).toThrow('storage offline')
	expect(await w.both()).toEqual([previous, previous])
})

it('a failed artifact rename leaves the old pair readable despite the staged file', async () => {
	const previous = old()
	const client = w.open({ ...disk, rename: failAsync })
	await expect(client.writeArtifacts(w.entry, w.build('later'))).rejects.toThrow('storage offline')
	expect(await w.both()).toEqual([previous, previous])
})

it('a cold artifact rename failure can be retried by another writer', async () => {
	const client = w.open({ ...disk, renameSync: fail })
	const data = w.build()
	expect(() => client.writeArtifactsSync(w.entry, data)).toThrow('storage offline')
	expect(fs.existsSync(w.metadata)).toBe(false)
	await w.cache.writeArtifacts(w.entry, data)
	expect(w.cache.readArtifactsSync(w.entry)).toEqual(data)
})

it('failure to stage a new metadata file creates a miss until the pair is rewritten', async () => {
	old()
	const data = w.build('new')
	const client = w.open({
		...disk,
		writeFileSync: (path, text) => {
			if (path.startsWith(`${w.metadata}.`)) fail()
			fs.writeFileSync(path, text)
		},
	})
	expect(() => client.writeArtifactsSync(w.entry, data)).toThrow('storage offline')
	expect(await w.both()).toEqual([undefined, undefined])
	await w.cache.writeArtifacts(w.entry, data)
	expect(w.cache.readArtifactsSync(w.entry)).toEqual(data)
})

it('an unchanged artifact can keep its previous configuration if the new metadata rename fails', async () => {
	const data = w.build()
	w.cache.writeArtifactsSync(w.entry, data, 'old')
	const client = w.open({
		...disk,
		renameSync: (from, to) => {
			if (String(to) === w.metadata) fail()
			fs.renameSync(from, to)
		},
	})
	expect(() => client.writeArtifactsSync(w.entry, data, 'new')).toThrow('storage offline')
	expect(await w.cache.readArtifacts(w.entry, 'old')).toEqual(data)
	expect(await w.cache.readArtifacts(w.entry, 'new')).toBeUndefined()
})

it('adapters without rename publish directly to the two final paths', async () => {
	const writes: string[] = []
	const client = w.open({
		...direct(),
		writeFileSync: (path, text) => {
			writes.push(path)
			fs.writeFileSync(path, text)
		},
	})
	client.writeArtifactsSync(w.entry, w.build())
	expect(writes).toEqual([w.artifact, w.metadata])
	expect(await w.cache.readArtifacts(w.entry)).toEqual(w.build())
})

it('an asynchronous adapter with only sync rename support still uses direct writes', async () => {
	const files = { ...disk, renameSync: fail }
	delete files.rename
	const writes: string[] = []
	const client = w.open({
		...files,
		writeFile: async (path, text) => {
			writes.push(String(path))
			await fs.promises.writeFile(path, text)
		},
	})
	await client.writeArtifacts(w.entry, w.build())
	expect(writes).toEqual([w.artifact, w.metadata])
})

it('a failure during direct metadata publication does not expose a mixed build', async () => {
	old()
	const client = w.open({
		...direct(),
		writeFile: async (path, data) => {
			if (String(path) === w.metadata) fail()
			await fs.promises.writeFile(path, data)
		},
	})
	await expect(client.writeArtifacts(w.entry, w.build('replacement'))).rejects.toThrow('storage offline')
	expect(await w.both()).toEqual([undefined, undefined])
})

it('a reader that cannot inspect cache existence reports the underlying storage failure', async () => {
	const client = w.open({ ...disk, existsSync: fail, exists: failAsync })
	expect(() => client.readArtifactsSync(w.entry)).toThrow('storage offline')
	await expect(client.readArtifacts(w.entry)).rejects.toThrow('storage offline')
})

it('metadata read failures propagate without discarding the previous build', async () => {
	const data = old()
	const client = w.open({ ...disk, readFileSync: fail, readFile: failAsync })
	expect(() => client.readArtifactsSync(w.entry)).toThrow('storage offline')
	await expect(client.readArtifacts(w.entry)).rejects.toThrow('storage offline')
	expect(w.cache.readArtifactsSync(w.entry)).toEqual(data)
})

it('non-missing source stat failures are reported instead of triggering recompilation', async () => {
	old()
	const client = w.open({ ...disk, statSync: fail, stat: failAsync })
	expect(() => client.readArtifactsSync(w.entry)).toThrow('storage offline')
	await expect(client.readArtifacts(w.entry)).rejects.toThrow('storage offline')
})

it('artifact read errors after successful validation reach both callers', async () => {
	old()
	const read = (path: string, encoding: BufferEncoding) =>
		path === w.artifact ? fail() : fs.readFileSync(path, encoding)
	const client = w.open({ ...disk, readFileSync: read, readFile: async (path, encoding) => read(path, encoding) })
	expect(() => client.readArtifactsSync(w.entry)).toThrow('storage offline')
	await expect(client.readArtifacts(w.entry)).rejects.toThrow('storage offline')
})

it('a cold lookup stops after checking the missing artifact path', async () => {
	const checks: string[] = []
	const exists = (path: string) => {
		checks.push(path)
		return false
	}
	const client = w.open({ ...disk, existsSync: exists, exists: async (path) => exists(path) })
	expect(client.readArtifactsSync(w.entry)).toBeUndefined()
	expect(await client.readArtifacts(w.entry)).toBeUndefined()
	expect(checks).toEqual([w.artifact, w.artifact])
})

it('an orphan artifact is never parsed when metadata is absent', async () => {
	old()
	fs.unlinkSync(w.metadata)
	const client = w.open({ ...disk, readFileSync: fail, readFile: failAsync })
	expect(client.readArtifactsSync(w.entry)).toBeUndefined()
	expect(await client.readArtifacts(w.entry)).toBeUndefined()
})

it('validating a stored build does not need write capabilities', async () => {
	const data = old()
	const client = w.open({ ...disk, mkdirSync: fail, mkdir: failAsync, writeFileSync: fail, writeFile: failAsync })
	expect(client.readArtifactsSync(w.entry)).toEqual(data)
	expect(await client.readArtifacts(w.entry)).toEqual(data)
})

it('publication uses already captured raw source text without rereading source files', async () => {
	const data = w.build()
	const client = w.open({ ...disk, readFileSync: fail, readFile: failAsync })
	await client.writeArtifacts(w.entry, data)
	client.writeArtifactsSync(w.entry, data)
	expect(await w.both()).toEqual([data, data])
})

it('a completed second writer between two renames cannot yield an incorrectly paired hit', async () => {
	const first = w.build('first'),
		second = w.build('second')
	const client = w.open({
		...disk,
		rename: async (from, to) => {
			if (String(to) === w.metadata) {
				w.cache.writeArtifactsSync(w.entry, second)
				expect(w.cache.readArtifactsSync(w.entry)).toEqual(second)
			}
			await fs.promises.rename(from, to)
		},
	})
	await client.writeArtifacts(w.entry, first)
	expect(await w.both()).toEqual([undefined, undefined])
	w.cache.writeArtifactsSync(w.entry, second)
	expect(await w.cache.readArtifacts(w.entry)).toEqual(second)
})
