import { runSync } from 'effect/Effect'
import { expect, it } from 'vitest'
import { resolveImports } from './resolveImports.js'
import { scanSolidityImports } from './utils/scanSolidityImports.js'
import { updateImportPath, updateImportPaths } from './utils/updateImportPath.js'
import { updatePragma } from './utils/updatePragma.js'

const seed = Number(process.env['FUZZ_SEED'] ?? 0x5011d) >>> 0
const runs = Number(process.env['FUZZ_RUNS'] ?? 160)
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('FUZZ_RUNS must be a positive integer')

function generator() {
	let state = seed
	return (max: number) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state * max) / 2 ** 32)
	}
}

type Next = (max: number) => number
const pick = <T>(next: Next, values: readonly T[]) => values[next(values.length)]!
const eols = ['\n', '\r', '\r\n']
const symbols = ['a', 'é', '🪴', '中', 'Ω', ' ', '"', "'", '\\', '\n', '\r', '\t', '&', '$', ';', '/', 'é']
const target = (next: Next) => Array.from({ length: 1 + next(20) }, () => pick(next, symbols)).join('')
const paths = (code: string) => scanSolidityImports(code).map((found) => found.path)

// A byte-level encoder independent of the scanner's Solidity escape decoder.
const encoded = (value: string) =>
	Array.from(Buffer.from(value), (byte) => '\\x' + byte.toString(16).padStart(2, '0')).join('')

function program(next: Next) {
	let code = 'pragma solidity ^0.8.20;\n'
	const expected: Array<{ path: string; start: number; end: number }> = []
	const frames: string[] = []
	for (let i = 0, count = 1 + next(8); i < count; i++) {
		const value = './Item' + next(4) + '.sol'
		const raw = next(2) ? encoded(value) : value
		const q = pick(next, ['"', "'"])
		const clause = pick(next, ['', '{A as B} from ', '* as P from '])
		const padding = pick(next, ['/* "fake"; */', '// fake "path";' + pick(next, eols), ' ', '\t'])
		code += '/* 🌐 import "skip"; */ import ' + clause + padding + q
		expected.push({ path: value, start: code.length, end: code.length + raw.length })
		frames.push(code)
		code += raw + q + ';' + pick(next, eols)
	}
	return { code, expected, frames }
}
function property(name: string, check: (next: Next) => void) {
	it(name, () => {
		expect(Number.isSafeInteger(runs) && runs > 0).toBe(true)
		const next = generator()
		for (let i = 0; i < runs; i++) {
			try {
				check(next)
			} catch (cause) {
				throw new Error('FUZZ_SEED=' + seed + ', iteration=' + i, { cause })
			}
		}
	})
}

property('scanner spans match independently recorded raw literal boundaries', (next) => {
	const { code, expected } = program(next)
	expect(scanSolidityImports(code)).toEqual(expected)
})

property('literal byte encoding is a left inverse of decoding for valid Unicode paths', (next) => {
	const value = target(next)
	expect(paths('import "' + encoded(value) + '";')).toEqual([value])
})

property('inserting a physical continuation between arbitrary UTF-8 bytes preserves the decoded path', (next) => {
	const value = target(next)
	const raw = encoded(value)
	const split = 4 * next(1 + raw.length / 4)
	const joined = raw.slice(0, split) + '\\' + pick(next, eols) + raw.slice(split)
	expect(paths('import "' + joined + '";')).toEqual([value])
})

property('rewrites round trip arbitrary quotes, controls and Unicode through each delimiter', (next) => {
	const value = target(next)
	const rewritten = updateImportPath('import "old"; import \'old\';', 'old', value)
	expect(paths(rewritten)).toEqual([value, value])
	expect(rewritten).not.toMatch(/[\r\n]/)
})

property('a single replacement changes only exact raw ranges selected by decoded names', (next) => {
	const { code, expected } = program(next)
	const key = pick(next, expected).path
	let oracle = code
	for (const item of expected.reverse()) {
		if (item.path === key) oracle = oracle.slice(0, item.start) + 'changed.sol' + oracle.slice(item.end)
	}
	expect(updateImportPath(code, key, 'changed.sol')).toBe(oracle)
})

property('independent import changes commute even when replacements have different lengths', (next) => {
	const { code } = program(next)
	const first = (s: string) => updateImportPath(s, './Item0.sol', 'a')
	const second = (s: string) => updateImportPath(s, './Item1.sol', 'long/path/to/second.sol')
	expect(first(second(code))).toBe(second(first(code)))
})

property('batch binding preserves source order and decoded graph identities', (next) => {
	const { code, expected } = program(next)
	const bindings = runSync(resolveImports('/app/Main.sol', code, {}, [], true))
	const rewritten = runSync(updateImportPaths(code, bindings))
	expect(paths(rewritten)).toEqual(expected.map((item) => '/app/' + item.path.slice(2)))
	expect(bindings.map((binding) => binding.original)).toEqual(expected.map((item) => item.path))
})

property('scanner offsets shift by the UTF-16 length of a non-directive prefix', (next) => {
	const { code, expected } = program(next)
	const prefix = 'string constant s = "' + encoded(target(next)) + '"; // 🏔️ import "ignored";' + pick(next, eols)
	expect(scanSolidityImports(prefix + code)).toEqual(
		expected.map(({ path, start, end }) => ({
			path,
			start: start + prefix.length,
			end: end + prefix.length,
		})),
	)
})

property('a buffer ending at an opening quote still reports every earlier completed import', (next) => {
	const { frames, expected } = program(next)
	const index = next(frames.length)
	const frame = frames[index]!
	expect(scanSolidityImports(frame)).toEqual([
		...expected.slice(0, index),
		{ path: '', start: frame.length, end: frame.length },
	])
})

property('source rewrites leave version validation and physical line breaks intact', (next) => {
	const { code, expected } = program(next)
	const rewritten = updateImportPath(code, pick(next, expected).path, target(next))
	expect(runSync(updatePragma(rewritten))).toBe(rewritten)
	expect(rewritten.match(/\r\n|\r|\n/g)).toEqual(code.match(/\r\n|\r|\n/g))
})
