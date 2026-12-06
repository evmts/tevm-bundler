import { appendFileSync, readFileSync } from 'node:fs'
import { Glob } from 'bun'

const out = process.env['UPHILL_METRICS']
if (!out) {
	console.error('UPHILL_METRICS is not set')
	process.exit(1)
}

const lines: string[] = []
const quote = (text: string) => JSON.stringify(text)

/** Blanks nested Lean block comments, line comments, and string contents. Keeps line numbers. */
const stripLean = (src: string): string => {
	let result = ''
	let depth = 0
	let inString = false
	for (let i = 0; i < src.length; i++) {
		const ch = src[i] as string
		const next = src[i + 1]
		if (inString) {
			if (ch === '\\') {
				result += '  '
				i++
			} else if (ch === '"') {
				inString = false
				result += ch
			} else {
				result += ch === '\n' ? '\n' : ' '
			}
		} else if (ch === '/' && next === '-') {
			depth++
			result += '  '
			i++
		} else if (depth > 0 && ch === '-' && next === '/') {
			depth--
			result += '  '
			i++
		} else if (depth > 0) {
			result += ch === '\n' ? '\n' : ' '
		} else if (ch === '-' && next === '-') {
			while (i < src.length && src[i] !== '\n') i++
			result += '\n'
		} else {
			if (ch === '"') inString = true
			result += ch
		}
	}
	return result
}

// 1. Lean 4 proofs in verify/lean
const leanFiles = [...new Glob('verify/lean/**/*.lean').scanSync('.')].filter((file) => !file.includes('.lake/')).sort()
let theorems = 0
for (const file of leanFiles) {
	const codeLines = stripLean(readFileSync(file, 'utf8')).split('\n')
	let violation: string | undefined
	codeLines.forEach((code, index) => {
		if (/^\s*(?:private\s+|protected\s+)?(?:theorem|lemma)\s+/.test(code)) theorems++
		const hit = /\b(sorry|admit|native_decide)\b/.exec(code)?.[1] ?? (/^\s*axiom\b/.test(code) ? 'axiom' : undefined)
		if (!violation && hit) violation = `line ${index + 1}: ${hit}`
	})
	lines.push(violation ? `lean-no-sorry ${file} fail note ${quote(violation)}` : `lean-no-sorry ${file} pass`)
}
lines.push(`lean-theorems ${theorems}`)

// 2. SMT-LIB2 theorem files (vacuity companions live in proofs/vacuity and are not counted)
lines.push(`smt-proofs ${[...new Glob('verify/smt/proofs/*.smt2').scanSync('.')].length}`)

// 3. Source pins
lines.push(`smt-source-pins ${Object.keys(JSON.parse(readFileSync('verify/smt/model_pins.json', 'utf8'))).length}`)

// 4. Fuzz suites
const fuzzSuites = [
	...new Glob('packages/*/src/**/*.fuzz.spec.ts').scanSync('.'),
	...new Glob('packages/*/src/fuzz_proptest.rs').scanSync('.'),
	...new Glob('verify/differential/*.mjs').scanSync('.'),
]
lines.push(`fuzz-suites ${fuzzSuites.length}`)

appendFileSync(out, `${lines.join('\n')}\n`)
