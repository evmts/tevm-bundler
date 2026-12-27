import path from 'node:path'
import { succeed } from 'effect/Effect'
import ts from 'typescript/lib/tsserverlibrary.js'
import { expect, it, vi } from 'vitest'
import { language } from './language.js'
import { SolFile } from './SolFile.js'

const fixture = vi.hoisted(() => ({ result: {} as unknown }))
vi.mock('solc', () => ({ default: {} }))
vi.mock('@tevm/base-bundler', () => ({ bundler: () => ({ resolveTsModuleSync: () => fixture.result }) }))
vi.mock('@tevm/bundler-cache', () => ({ createCache: () => ({}) }))
vi.mock('./loadProjectConfig.js', () => ({
	loadProjectConfig: () => succeed({ projectRoot: process.cwd(), config: { cacheDir: '.unused' } }),
}))

const seed = Number(process.env['FUZZ_SEED'] ?? 0x1a5450) >>> 0
const runs = Number(process.env['FUZZ_RUNS'] ?? 120)
const filename = path.resolve('Generated.sol')
const snapshot = ts.ScriptSnapshot.fromString

function generator(initial: number) {
	let state = initial
	return (max: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 2 ** 32) * max)
	}
}

type Decl = { name: string; offset: number; exported: boolean; alias: boolean }
function sample(next: (max: number) => number) {
	const chars = ['𠮷', 'α', '→', 'é', '🧑‍💻', ' ', 'x', 'क', '海', 'Ω']
	const comment = () =>
		'// ' + Array.from({ length: 1 + next(12) }, () => chars[next(chars.length)]).join('') + (next(2) ? '\r\n' : '\n')
	const count = 1 + next(8)
	let source = ''
	const declarations: Decl[] = []
	for (let i = 0; i < count; ++i) {
		const name = 'T_' + i + '_' + next(1000)
		source += comment() + 'contract '
		declarations.push({ name, offset: source.length, exported: i === 0 || next(3) !== 0, alias: next(2) === 1 })
		source += name + ' {}\n'
	}
	const order = declarations.slice()
	for (let i = order.length - 1; i > 0; i--) {
		const j = next(i + 1)
		const saved = order[i]!
		order[i] = order[j]!
		order[j] = saved
	}
	let code = ''
	const positions = new Map<string, number>()
	for (const { name, exported, alias } of order) {
		code += comment()
		if (!exported) {
			code += 'const ' + name + ' = 0\n'
			continue
		}
		code += alias ? 'export { binding_' + name + ' as ' : 'export const '
		positions.set(name, code.length)
		code += name + (alias ? ' }\n' : ' = 1\n')
	}
	return { source, declarations, code, positions }
}

type Sample = ReturnType<typeof sample>
function bundle({ code, source, declarations }: Sample) {
	const nodes = declarations.map(({ name, offset }) => ({
		nodeType: 'ContractDefinition',
		name,
		nameLocation: [Buffer.byteLength(source.slice(0, offset)), name.length, 0].join(':'),
	}))
	return { code, asts: { [filename]: { nodeType: 'SourceUnit', nodes } } }
}

function property(title: string, check: (input: Sample, file: SolFile, next: (max: number) => number) => void) {
	it(title, () => {
		expect(Number.isSafeInteger(runs) && runs > 0).toBe(true)
		const next = generator(seed)
		for (let i = 0; i < runs; i++) {
			const input = sample(next)
			fixture.result = bundle(input)
			const file = new SolFile(filename, snapshot(input.source))
			try {
				check(input, file, next)
			} catch (cause) {
				throw new Error('FUZZ_SEED=' + seed + ', iteration=' + i, { cause })
			}
		}
	})
}

property('UTF-8 compiler positions map to the original UTF-16 declaration spans', (input, file) => {
	const expected = input.declarations.filter((decl) => decl.exported).map(({ offset, name }) => [offset, name.length])
	expect(file.mappings.map((mapping) => [mapping.sourceOffsets[0], mapping.lengths[0]])).toEqual(expected)
})

property('permuting and aliasing generated exports preserves name correspondence', (input, file) => {
	expect(file.mappings).toHaveLength(input.positions.size)
	for (const mapping of file.mappings) {
		const start = mapping.sourceOffsets[0]!
		const name = input.source.slice(start, start + mapping.lengths[0]!)
		expect(mapping.generatedOffsets).toEqual([input.positions.get(name)])
	}
})

property('inserting a multibyte source comment shifts only the source side of every mapping', (input, file, next) => {
	const prefix = '// ' + '😺'.repeat(1 + next(10)) + '\r\n'
	const source = prefix + input.source
	const declarations = input.declarations.map((d) => ({ ...d, offset: d.offset + prefix.length }))
	const expected = file.mappings.map((m) => ({ ...m, sourceOffsets: [m.sourceOffsets[0]! + prefix.length] }))
	fixture.result = bundle({ ...input, source, declarations })
	file.update(snapshot(source))
	expect(file.mappings).toEqual(expected)
})

property('a generated header moves generated spans without changing source coordinates', (input, file, next) => {
	const prefix = '// ' + '€'.repeat(next(15)) + '\n'
	const expected = file.mappings.map((m) => ({ ...m, generatedOffsets: [m.generatedOffsets[0]! + prefix.length] }))
	fixture.result = bundle({ ...input, code: prefix + input.code })
	file.update(snapshot(input.source))
	expect(file.mappings).toEqual(expected)
})

property('a stale compiler name drops only the affected mapping', (input, file, next) => {
	const exported = input.declarations.filter((d) => d.exported)
	const { offset } = exported[next(exported.length)]!
	const expected = file.mappings.filter((m) => m.sourceOffsets[0] !== offset)
	file.update(snapshot(input.source.slice(0, offset) + 'Z' + input.source.slice(offset + 1)))
	expect(file.mappings).toEqual(expected)
})

property('splitting and rejoining generated text at arbitrary editor positions is lossless', ({ code }, file, next) => {
	const split = next(code.length + 1)
	expect(file.snapshot.getText(0, split) + file.snapshot.getText(split, file.snapshot.getLength())).toBe(code)
})

property('undo after replacing all declarations restores the original view and ranges', (input, file, next) => {
	const original = file.mappings
	const replacement = sample(next)
	fixture.result = bundle(replacement)
	file.update(snapshot(replacement.source))
	fixture.result = bundle(input)
	file.update(snapshot(input.source))
	expect(file.mappings).toEqual(original)
	expect(file.snapshot.getText(0, file.snapshot.getLength())).toBe(input.code)
})

property('a declaration sidecar or generated script suffix is never classified as Solidity', ({ declarations }) => {
	for (const { name } of declarations) {
		const base = '/src/' + name + '.sol'
		expect(language.getLanguageId({ path: base })).toBe('solidity')
		for (const suffix of ['.d.ts', '.ts', '.js', '.map'])
			expect(language.getLanguageId({ path: base + suffix })).toBeUndefined()
	}
})
