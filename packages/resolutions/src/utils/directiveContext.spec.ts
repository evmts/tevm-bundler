import { flip, runSync } from 'effect/Effect'
import { describe, expect, it } from 'vitest'
import { updatePragma } from './updatePragma.js'

function accepted(source: string) {
	expect(runSync(updatePragma(source))).toBe(source)
}
function rejected(source: string) {
	expect(runSync(flip(updatePragma(source)))).toMatchObject({ _tag: 'NoPragmaFoundError' })
}

describe('pragma discovery while walking imported files', () => {
	it('an import path containing a whole directive cannot supply the version', () => {
		rejected('import "pragma solidity ^0.8.0;";')
	})

	it('an escaped quote inside a literal does not expose a false directive', () => {
		rejected('string s = "say \\"pragma solidity 0.8.0;\\"";')
	})

	it('a closed comment containing a semicolon cannot truncate a comparator set', () => {
		accepted('pragma solidity >=0.8 /* ; */ <0.9;')
	})

	it('a line comment can separate both sides of an alternative', () => {
		accepted('pragma solidity ^0.7.1 || // newer\r\n^0.8.20;')
	})

	it('a pragma split across lines preserves its exact layout', () => {
		accepted('pragma\r\nsolidity\n >= 0.8.20\n < 0.9.0\n;')
	})

	it('an identifier containing the solidity token is not a version directive', () => {
		rejected('pragma solidityVersion 0.8.0;')
	})

	it('an ABI-only pragma cannot substitute for the compiler version', () => {
		rejected('pragma abicoder v2; contract A {}')
	})

	it('a complete later version directive is still detected after an incomplete expression', () => {
		accepted('pragma solidity >=; pragma solidity ^0.8.20;')
	})

	it('an unterminated block comment masks an apparent version at EOF', () => {
		rejected('/* metadata\npragma solidity ^0.8.0;')
	})

	it('a version present only inside a comment leaves the directive empty', () => {
		rejected('pragma solidity /* ^0.8.0 */;')
	})

	it('a quoted version cannot become an unquoted comparator', () => {
		rejected('pragma solidity "0.8.20";')
	})

	it('a missing statement terminator cannot borrow one from the contract body', () => {
		rejected('pragma solidity 0.8.20\ncontract A { uint public x; }')
	})

	it('all alternatives including internal groups must be nonempty', () => {
		rejected('pragma solidity ^0.7 || /* future */ || ^0.8;')
	})

	it('version parsing starts fresh after a comparator failure', () => {
		rejected('pragma solidity >=0.8.20 <;')
		accepted('pragma solidity >=0.8.20 <0.9;')
	})

	it('validates a mixed range and comparator disjunction without selecting a compiler', () => {
		accepted('pragma solidity 0.6.1 - 0.6.4 || >=0.8.12 <0.9;')
	})
})
