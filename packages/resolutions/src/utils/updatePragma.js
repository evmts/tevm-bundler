import { fail, succeed } from 'effect/Effect'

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

// Check the shape of each alternative. Only solc decides whether its
// version satisfies the constraints, so preserve all operators and whitespace.
const pragmaPattern = /\bpragma\s+solidity\s+([^;]+);/g
const comparatorSet = /^(?:[=~^]|[<>]=?)?\s*\d+\.\d+\.\d+(?:\s*[<>]=?\s*\d+\.\d+\.\d+)*$/

/**
 * Validates that a Solidity file has a pragma without changing its version constraints.
 * @param {string} solidityCode The Solidity code to update.
 * @param {string} [version] Unused legacy override.
 * @returns {import("effect/Effect").Effect<string, NoPragmaFoundError, never>} The Solidity code.
 */
export const updatePragma = (solidityCode, version) => {
	void version
	for (const [, constraints] of solidityCode.matchAll(pragmaPattern)) {
		if (constraints?.split('||').every((part) => comparatorSet.test(part.trim()))) return succeed(solidityCode)
	}
	return fail(new NoPragmaFoundError('No valid pragma statement found.'))
}
