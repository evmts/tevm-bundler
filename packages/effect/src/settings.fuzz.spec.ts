import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Effect, Exit, Logger } from 'effect'
import { expect, it } from 'vitest'
import { fileExists, logAllErrors, parseJson, resolveAsync, resolveSync } from './index.js'
import { project } from './testing-utils.project.js'

const seed = Number(process.env['TEST_SEED'] ?? 237149)
function generator(offset: number) {
	let s = (seed + offset) >>> 0
	return (n: number) => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0
		return Math.floor((s / 4294967296) * n)
	}
}
const alphabet = ['a', 'b', '0', '/', '*', '"', '\\', '\n', '月', '👩‍💻', ' ', '\u0301', ':', ',', '\t', '\u0000']
const word = (draw: (n: number) => number) =>
	Array.from({ length: draw(24) }, () => alphabet[draw(alphabet.length)]!).join('')
it('matches native JSON decoding on generated settings and escaped keys', () => {
	const draw = generator(11)
	for (let i = 0; i < 200; i++) {
		const pairs = Array.from({ length: 1 + draw(8) }, () => [
			word(draw),
			{ title: word(draw), limit: draw(2000), flags: [draw(2) === 1, null] },
		])
		const json = JSON.stringify(Object.fromEntries(pairs))
		expect(Effect.runSync(parseJson(json)), String(i)).toStrictEqual(JSON.parse(json))
	}
})
it('preserves strings resembling comments while ignoring generated comments between them', () => {
	const draw = generator(22)
	for (let i = 0; i < 150; i++) {
		const list = Array.from({ length: 1 + draw(8) }, () => word(draw))
		const json = `[${list.map((v) => JSON.stringify(v)).join(draw(2) ? ',/* , ] */' : ',// value\r\n')},]`
		expect(Effect.runSync(parseJson(json)), String(i)).toStrictEqual(list)
	}
})
it('rejects generated incomplete property values without losing the typed failure', () => {
	const draw = generator(33)
	for (let i = 0; i < 120; i++) {
		const key = JSON.stringify(word(draw))
		const value = JSON.stringify(word(draw))
		const json = `{${key}:${value.slice(0, draw(value.length))}}`
		const failure = Effect.runSync(Effect.flip(parseJson(json)))
		expect(failure._tag).toBe('ParseJsonError')
		expect(failure.cause).toBeInstanceOf(AggregateError)
	}
})
it('visits every distinct node of a generated chain once before a back-edge', () => {
	const draw = generator(44)
	for (let trial = 0; trial < 64; trial++) {
		const links = Array.from({ length: 1 + draw(48) }, () => new Error(word(draw)))
		const stop = draw(links.length + 1)
		let reads = 0
		for (const [i, link] of links.entries()) {
			Object.defineProperty(link, 'cause', {
				get: () => (++reads > links.length ? undefined : (links[i + 1] ?? links[stop])),
			})
		}
		const logged: unknown[] = []
		const logger = Logger.make(({ message }) => logged.push(...(message as unknown[])))
		Effect.runSync(logAllErrors(links[0]).pipe(Effect.provide(Logger.replace(Logger.defaultLogger, logger))))
		expect(reads).toBe(links.length)
		expect(logged).toHaveLength(links.length)
		logged.forEach((node, i) => {
			expect(node).toBe(links[links.length - 1 - i])
		})
	}
})
it('resolution tracks publication and removal of competing entry types after each operation', async () => {
	const draw = generator(55),
		p = project()
	const extensions = ['.json', '.sol', '.js']
	const available = new Set<string>()
	try {
		for (let step = 0; step < 80; step++) {
			const ext = extensions[draw(3)]!
			const id = `main${ext}`
			if (draw(2)) {
				p.put(id, '{}')
				available.add(ext)
			} else {
				rmSync(join(p.root, id), { force: true })
				available.delete(ext)
			}
			const chosen = extensions.find((x) => available.has(x))
			const options = { basedir: p.root, extensions }
			const sync = Effect.runSyncExit(resolveSync('./main', options))
			const asyncResult = await Effect.runPromiseExit(resolveAsync('./main', options))
			for (const result of [sync, asyncResult]) {
				expect(Exit.isSuccess(result), String(step)).toBe(chosen !== undefined)
				if (Exit.isSuccess(result)) expect(result.value).toBe(join(p.root, `main${chosen}`))
			}
		}
	} finally {
		p.remove()
	}
})
it('replays a directory inventory after generated writes, overwrites and removals', async () => {
	const draw = generator(66),
		p = project()
	const files = ['first.json', 'second.json', 'space here.json', '月.json']
	const checks = Effect.forEach(files, (id) => fileExists(join(p.root, id)), { concurrency: 3 })
	const live = new Set<string>()
	try {
		for (let i = 0; i < 64; i++) {
			const id = files[draw(files.length)]!
			if (draw(3) === 0) {
				live.delete(id)
				rmSync(join(p.root, id), { force: true })
			} else {
				live.add(id)
				p.put(id, word(draw))
			}
			expect(await Effect.runPromise(checks)).toEqual(files.map((f) => live.has(f)))
		}
	} finally {
		p.remove()
	}
})
