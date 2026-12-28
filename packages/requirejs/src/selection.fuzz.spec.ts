import { mkdtempDisposableSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { requirejsFileAccessObject as fs, requirejsPluginTevm } from './index.js'
import { amd } from './testing-utils.amd.js'

vi.mock('@tevm/base-bundler', () => ({
	getContractPath: () => '@tevm/contract',
	bundler: () => ({
		resolveCjsModule: async (path: string, _base: string, ast: boolean, bytecode: boolean) => ({
			code: `module.exports=${JSON.stringify({ path, ast, bytecode })}`,
		}),
	}),
}))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('@tevm/config', async () => {
	const { succeed } = await import('effect/Effect')
	return { loadConfig: () => succeed({ cacheDir: 'cache' }), defaultConfig: {} }
})

const seed = Number(process.env['TEST_SEED'] ?? 41839)
function random(salt: number) {
	let state = (seed ^ salt) >>> 0
	return (limit: number) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0
		return Math.floor((state * limit) / 4294967296)
	}
}
const extensions = ['ts', 'js', 'mjs', 'cjs', 'd.ts'] as const
type Ext = (typeof extensions)[number]
function fixture() {
	const root = mkdtempDisposableSync(join(tmpdir(), 'tevm-selection-'))
	const loader = requirejsPluginTevm()
	const toUrl = (name: string) => join(root.path, name)
	const put = (name: string, ext: Ext, value: string | undefined) => {
		const path = toUrl(`${name}.${ext}`)
		if (value === undefined) rmSync(path, { force: true })
		else fs.writeFileSync(path, value)
	}
	const check = async (name: string, expected: string | undefined, script: boolean, alias = name) => {
		const texts: string[] = []
		const errors: Error[] = []
		await loader.load(
			alias,
			{
				toUrl: (id) => {
					expect(id).toBe(alias)
					return toUrl(name)
				},
			},
			{ fromText: (text) => texts.push(text), error: (e) => errors.push(e) },
			null,
		)
		expect(errors).toEqual([])
		expect(texts).toHaveLength(1)
		if (expected !== undefined) expect(texts[0]).toBe(expected)
		else expect(amd(texts[0] ?? '').factory({})).toEqual({ path: toUrl(name), ast: false, bytecode: script })
	}
	return { put, check, [Symbol.dispose]: () => root[Symbol.dispose]() }
}
it('exhausts runtime and declaration masks with and without script bytecode', async () => {
	using f = fixture()
	for (const script of [true, false]) {
		const name = script ? 'Entry.s.sol' : 'Entry.sol'
		for (let mask = 0; mask < 32; mask++) {
			extensions.forEach((ext, i) => {
				f.put(name, ext, mask & (1 << i) ? ext : undefined)
			})
			const selected = mask & 1 ? 'ts' : mask & 2 ? 'js' : mask & 4 ? 'mjs' : mask & 8 ? 'cjs' : undefined
			await f.check(name, selected, script)
		}
	}
})
it('exhausts three-action histories of publishing and withdrawing TS and JS files', async () => {
	using f = fixture()
	for (let trace = 0; trace < 64; trace++) {
		const name = `Module${trace}.sol`
		let ts: string | undefined, js: string | undefined
		for (let step = 0; step < 3; step++) {
			const action = (trace >> (step * 2)) & 3
			if (action < 2) {
				ts = action === 0 ? `ts${step}` : undefined
				f.put(name, 'ts', ts)
			} else {
				js = action === 2 ? `js${step}` : undefined
				f.put(name, 'js', js)
			}
			await f.check(name, ts ?? js, false)
		}
	}
})
it('exhausts request aliases against a finite language of script-like endings', async () => {
	using f = fixture()
	for (const alias of ['Call.s.sol', 'Call.sol', 'opaque']) {
		for (const marker of ['s', 'S', 'ss', '']) {
			for (const end of ['sol', 'SOL', 'sol.js', 'sol.bak']) {
				await f.check(`P.${marker}.${end}`, undefined, marker === 's' && end === 'sol', alias)
			}
		}
	}
})
it('exhausts two-resource sidecar presence under simultaneous requests', async () => {
	using f = fixture()
	for (const a of [undefined, 'ts', 'js', 'mjs', 'cjs'] as const) {
		for (const b of [undefined, 'ts', 'js', 'mjs', 'cjs'] as const) {
			const left = `Left-${a}-${b}.sol`,
				right = `Right-${a}-${b}.s.sol`
			if (a) f.put(left, a, 'left')
			if (b) f.put(right, b, 'right')
			await Promise.all([f.check(left, a ? 'left' : undefined, false), f.check(right, b ? 'right' : undefined, true)])
		}
	}
})
it(`seed ${seed} tracks interleaved edits against independent per-resource priority maps`, async () => {
	using f = fixture()
	const pick = random(1)
	const states = Array.from({ length: 5 }, () => new Map<Ext, string>())
	for (let step = 0; step < 120; step++) {
		const index = pick(states.length)
		const state = states[index]
		const ext = extensions[pick(extensions.length)]
		if (!state || !ext) throw new Error('Invalid generator index')
		const name = `Item${index}.sol`
		const value = pick(3) === 0 ? undefined : `revision ${step}`
		if (value === undefined) state.delete(ext)
		else state.set(ext, value)
		f.put(name, ext, value)
		await f.check(name, state.get('ts') ?? state.get('js') ?? state.get('mjs') ?? state.get('cjs'), false)
	}
})
it(`seed ${seed} preserves generated UTF-8 content and whitespace exactly`, async () => {
	using f = fixture()
	const pick = random(2)
	const alphabet = ['\uFEFF', '\r', '\n', '\t', 'π', '🌊', '\0', ' ', '$&', '/**/', 'e\u0301']
	for (let i = 0; i < 48; i++) {
		const value = Array.from({ length: pick(100) }, () => alphabet[pick(alphabet.length)]).join('')
		f.put('Output.sol', 'js', value)
		await f.check('Output.sol', value, false)
	}
})
it(`seed ${seed} maps generated symbolic ids to independent physical filenames`, async () => {
	using f = fixture()
	const pick = random(3)
	for (let i = 0; i < 48; i++) {
		const script = pick(2) === 1
		const alias = `@pkg/${pick(8)}${script ? '.sol' : '.s.sol'}`
		const name = `Ü ${i}-${pick(1024)}${script ? '.s.sol' : '.sol'}`
		await f.check(name, undefined, script, alias)
	}
})
it(`seed ${seed} concurrent reads agree with shuffled sidecar publication order`, async () => {
	using f = fixture()
	const pick = random(4)
	for (let round = 0; round < 10; round++) {
		const reads: Promise<void>[] = []
		for (let i = 0; i < 8; i++) {
			const name = `R${round}_${i}.sol`
			const candidates = [...extensions]
			const count = pick(6)
			let winner = 4
			for (let n = 0; n < count; n++) {
				const [ext] = candidates.splice(pick(candidates.length), 1)
				if (!ext) throw new Error('Missing candidate')
				winner = Math.min(winner, extensions.indexOf(ext))
				f.put(name, ext, ext + name)
			}
			reads.push(f.check(name, winner < 4 ? extensions[winner] + name : undefined, false))
		}
		await Promise.all(reads)
	}
})
