import { fail, succeed } from 'effect/Effect'
import { skipComment, skipString } from './scanSolidityImports.js'

export class NoPragmaFoundError extends Error {
	/**
	 * @type {'NoPragmaFoundError'}
	 */
	_tag = 'NoPragmaFoundError'
	/**
	 * @type {'NoPragmaFoundError'}
	 * @override
	 */
	name = 'NoPragmaFoundError'
}

/** Ignore comments and quoted text, retaining token boundaries. @param {string} code */
const directives = (code) => {
	let start = 0
	let text = ''
	for (let i = 0; i < code.length; i++) {
		const literal = code[i] === '"' || code[i] === "'"
		const end = literal ? skipString(code, i) : skipComment(code, i)
		if (end === i) continue
		text += code.slice(start, i) + (literal ? '""' : ' ')
		start = end
		i = end - 1
	}
	return text + code.slice(start)
}

// Recognize version expressions without evaluating them against the compiler.
const pragmaPattern = /(?<![\w$])pragma\s+solidity\b([^;]+);/g
const versionNumber = /(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}/
const range = new RegExp(`^${versionNumber.source}\\s*-\\s*${versionNumber.source}$`)
const comparator = new RegExp(`(?:[=~^]|[<>]=?)?\\s*${versionNumber.source}(?=$|[\\s=~^<>])\\s*`, 'y')

/** @param {string} alternative */
const validSet = (alternative) => {
	const text = alternative.trim()
	if (range.test(text)) return true
	let pos = 0
	while (pos < text.length) {
		comparator.lastIndex = pos
		if (!comparator.test(text)) return false
		pos = comparator.lastIndex
	}
	return pos > 0
}

/**
 * Validates that a Solidity file has a pragma without changing its version constraints.
 * @param {string} solidityCode The Solidity code to update.
 * @param {string} [version] Unused legacy override.
 * @returns {import("effect/Effect").Effect<string, NoPragmaFoundError, never>} The Solidity code.
 */
export const updatePragma = (solidityCode, version) => {
	void version
	for (const [, constraints] of directives(solidityCode).matchAll(pragmaPattern)) {
		if (constraints?.split('||').every(validSet)) return succeed(solidityCode)
	}
	return fail(new NoPragmaFoundError('No valid pragma statement found.'))
}
