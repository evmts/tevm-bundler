/**
 * Version pragmas. The pipeline rejects some spellings and solc rejects unsatisfied ranges.
 * Both cases go to the solc path so that the user sees the usual diagnostic.
 */
import { Unsupported } from './lexer.mjs'

/** Spellings that `updatePragma` in `@tevm/resolutions` accepts. It wants one full version, or `>=a<b`. */
const ACCEPTED = [
	/pragma\s+solidity\s+(?:\^|~|>|>=|<|<=)?\s*\d+\.\d+\.\d+\s*;/,
	/pragma\s+solidity\s+>=?\d+\.\d+\.\d+\s*<\s*\d+\.\d+\.\d+\s*;/,
]

/** @param {number[]} a @param {number[]} b */
const compare = (a, b) =>
	/** @type {number} */ (a.map((part, i) => part - /** @type {number} */ (b[i])).find((d) => d !== 0) ?? 0)

/**
 * @param {import('./parser.mjs').Unit} unit
 * @param {string} version
 */
export const satisfiesPragma = (unit, version) => {
	const { code } = unit.tokens
	if (!ACCEPTED.some((pattern) => pattern.test(code)))
		throw new Unsupported('no pragma the pipeline accepts', unit.file)
	const target = version.split('.').map(Number)
	for (const words of unit.pragmas) {
		if (words[0] === 'abicoder' || words[0] === 'experimental') {
			if (words[0] === 'abicoder' && words[1] !== 'v2') throw new Unsupported('ABI coder v1', unit.file)
			continue
		}
		if (words[0] !== 'solidity') throw new Unsupported(`pragma ${words[0]}`, unit.file)
		const text = words.slice(1).join('')
		const terms = [...text.matchAll(/(\^|~|>=|<=|>|<|=)?(\d+)\.(\d+)\.(\d+)/g)]
		if (terms.length === 0 || terms.map((m) => m[0]).join('') !== text)
			throw new Unsupported(`pragma ${text}`, unit.file)
		for (const [, operator = '=', ...parts] of terms) {
			const wanted = parts.map(Number)
			const order = compare(target, wanted)
			const [major, minor] = wanted
			const sameMinor = target[0] === major && target[1] === minor
			const satisfied = {
				'=': order === 0,
				'>=': order >= 0,
				'<=': order <= 0,
				'>': order > 0,
				'<': order < 0,
				'~': order >= 0 && sameMinor,
				'^': order >= 0 && (major === 0 ? sameMinor : target[0] === major),
			}[operator]
			if (!satisfied) throw new Unsupported(`pragma ${text} excludes ${version}`, unit.file)
		}
	}
}
