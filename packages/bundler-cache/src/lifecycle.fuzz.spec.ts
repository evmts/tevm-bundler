import * as fs from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it } from 'vitest'
import { fixture, replace, timestamp } from './testing-utils.cache.js'

let w: ReturnType<typeof fixture>
beforeEach(() => {
	w = fixture()
	return w.cleanup
})

const seed = Number(process.env['TEST_SEED'] ?? 94183)
const random = () => {
	if (!Number.isSafeInteger(seed)) throw new Error('TEST_SEED must be an integer')
	let state = seed >>> 0
	return (limit: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * limit)
	}
}

it('all artifact and metadata presence combinations require both files', async () => {
	const data = w.build()
	for (let mask = 0; mask < 4; mask++) {
		w.cache.writeArtifactsSync(w.entry, data)
		if (!(mask & 1)) fs.unlinkSync(w.artifact)
		if (!(mask & 2)) fs.unlinkSync(w.metadata)
		const expected = mask === 3 ? data : undefined
		expect(await w.both(), String(mask)).toEqual([expected, expected])
	}
})

it('every omitted, empty and distinct build label combination follows the optional-reader policy', async () => {
	const labels = [undefined, '', 'dev', 'release']
	for (const saved of labels) {
		const data = w.build(`config ${String(saved)}`)
		await w.cache.writeArtifacts(w.entry, data, saved)
		for (const requested of labels) {
			const expected = requested === undefined || requested === saved ? data : undefined
			expect(await w.both(w.entry, requested), JSON.stringify({ saved, requested })).toEqual([expected, expected])
		}
	}
})

it('all three-source subsets invalidate on a pinned same-length change to any tracked file', async () => {
	const data = w.build()
	w.cache.writeArtifactsSync(w.entry, data)
	for (let mask = 0; mask < 8; mask++) {
		for (const [index, path] of w.paths.entries()) {
			const initial = data.modules[path]!.rawCode!
			replace(path, mask & (1 << index) ? initial.replace('contract', 'abstract') : initial)
		}
		const expected = mask === 0 ? data : undefined
		expect(await w.both(), String(mask)).toEqual([expected, expected])
	}
})

it('all 27 three-step declaration histories match a last-write or deletion model', async () => {
	const actions = ['sync', 'async', 'clear'] as const
	for (const a of actions)
		for (const b of actions)
			for (const c of actions) {
				const trace = [a, b, c]
				const id = `sample/${trace.join('-')}.sol`
				let expected: string | undefined
				for (const [i, action] of trace.entries()) {
					const next = `${action} ${i}`
					if (action === 'sync') w.cache.writeDtsSync(id, next)
					else if (action === 'async') await w.cache.writeDts(id, next)
					else fs.rmSync(join(w.root, '.tevm', id, 'contract.d.ts'), { force: true })
					expected = action === 'clear' ? undefined : next
					expect(w.open().readDtsSync(id), trace.join(',')).toBe(expected)
					expect(await w.open().readDts(id), trace.join(',')).toBe(expected)
				}
			}
})

it('all combinations of source timestamp, size and content availability obey legacy fallback', async () => {
	for (let mask = 0; mask < 8; mask++) {
		const raw = 'contract Value {}'
		replace(w.leaf, raw)
		const data = w.build()
		if (mask & 1) data.modules[w.leaf]!.rawCode = null
		w.cache.writeArtifactsSync(w.entry, data)
		replace(w.leaf, mask & 2 ? 'contract Longer {}' : 'contract Other {}', timestamp + (mask & 4 ? 10 : 0))
		const expected = mask === 1 ? data : undefined
		expect(await w.both(), String(mask)).toEqual([expected, expected])
	}
})

it('seeded edit and rebuild histories agree with a last-published source snapshot', async () => {
	const draw = random()
	const history: string[] = []
	let current = 0
	const code = (n: number) => `contract Value${n} {}`
	replace(w.leaf, code(current))
	let saved: { revision: number; label: string; data: ReturnType<typeof w.build> } | undefined
	for (let i = 0; i < 50; i++) {
		const action = draw(5)
		const label = `config${draw(2)}`
		history.push(`${action}:${label}`)
		if (action <= 1) {
			current = draw(5)
			replace(w.leaf, code(current))
		} else if (action <= 3) {
			const data = w.build(`build ${i}`)
			if (action === 2) w.open().writeArtifactsSync(w.entry, data, label)
			else await w.open().writeArtifacts(w.entry, data, label)
			saved = { revision: current, label, data }
		}
		const expected = saved?.revision === current && label === saved.label ? saved.data : undefined
		expect(await w.both(w.entry, label), `TEST_SEED=${seed} ${history.join(',')}`).toEqual([expected, expected])
	}
})

it('seeded generated file operations isolate both file kinds across multiple module ids', async () => {
	const draw = random()
	const expected = new Map<string, string>()
	const history: string[] = []
	for (let i = 0; i < 72; i++) {
		const id = `pkg${draw(4)}/Box.sol`
		const dts = draw(2) === 0
		const key = id + (dts ? ':types' : ':module')
		const action = draw(3)
		const next = `// ${i} café\n`
		history.push(`${key} ${action}`)
		if (action === 0) {
			if (dts) w.cache.writeDtsSync(id, next)
			else w.cache.writeMjsSync(id, next)
		} else if (action === 1) {
			if (dts) await w.cache.writeDts(id, next)
			else await w.cache.writeMjs(id, next)
		}
		if (action !== 2) expected.set(key, next)
		const label = `TEST_SEED=${seed} ${history.join(',')}`
		expect(w.open().readDtsSync(id), label).toBe(expected.get(`${id}:types`))
		expect(await w.open().readMjs(id), label).toBe(expected.get(`${id}:module`))
	}
})

it('seeded Unicode and whitespace documentation round trips preserve the complete artifact', async () => {
	const draw = random()
	const fragments = ['β', '\r\n', '\n', '\t', ' ', '"', '🌿', '\\', '字', 'A']
	for (let i = 0; i < 24; i++) {
		const notice = Array.from({ length: draw(60) }, () => fragments[draw(fragments.length)]).join('')
		const data = w.build(notice)
		if (i % 2) await w.cache.writeArtifacts(w.entry, data)
		else w.cache.writeArtifactsSync(w.entry, data)
		expect(await w.both(), `TEST_SEED=${seed} document ${i}`).toStrictEqual([data, data])
	}
})

it('seeded source enumeration order cannot hide a change to any one dependency', async () => {
	const draw = random()
	for (let i = 0; i < 24; i++) {
		const ordered = w.paths
			.map((path) => ({ path, rank: draw(1000) }))
			.sort((a, b) => a.rank - b.rank)
			.map((item) => item.path)
		const data = w.build(`order ${i}`, ordered)
		await w.cache.writeArtifacts(w.entry, data)
		const changed = ordered[draw(ordered.length)]!
		const raw = data.modules[changed]!.rawCode!
		replace(changed, raw.replace('contract', 'abstract'))
		expect(await w.both(), `TEST_SEED=${seed} permutation ${i}`).toEqual([undefined, undefined])
		replace(changed, raw)
		expect(w.cache.readArtifactsSync(w.entry)).toEqual(data)
	}
})
