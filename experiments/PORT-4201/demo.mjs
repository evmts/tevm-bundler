/** Runs in any JavaScript engine: engine.mjs has no imports and the files here are in memory. */
import { createImpactGraph } from './engine.mjs'

/** @type {Record<string, string>} */
const disk = {
	'/app/Vault.sol':
		'import {Math} from "../lib/Math.sol";\ncontract Vault { function share(uint a) external pure returns (uint) { return Math.half(a); } }',
	'/app/Token.sol': 'contract Token { function name() external pure returns (string memory) { return "T"; } }',
	'/lib/Math.sol':
		'library Math { error Odd(uint a); function half(uint a) internal pure returns (uint) { return a / 2; } }',
}
const graph = createImpactGraph({ files: { read: (path) => disk[path] } })
graph.track('/app/Vault.sol')
graph.track('/app/Token.sol')

const edit = (
	/** @type {string} */ title,
	/** @type {string} */ path,
	/** @type {string} */ from,
	/** @type {string} */ to,
) => {
	disk[path] = disk[path].replace(from, to)
	const verdicts = [...graph.update([path])].map(
		([entry, { verdict, why }]) => `${entry} ${verdict}${why.length ? ` (${why.join('; ')})` : ''}`,
	)
	console.log(`${title}: ${verdicts.join(', ') || 'nothing to do'}`)
}
edit('comment', '/lib/Math.sol', 'library', '// rounds down\nlibrary')
edit('new arithmetic', '/lib/Math.sol', 'a / 2', '(a + 1) / 2')
edit('new revert', '/lib/Math.sol', 'return (a', 'if (a % 2 == 1) revert Odd(a); return (a')
edit('half-typed', '/lib/Math.sol', 'revert Odd(a); return', 'revert Odd(a')
edit('typo fixed', '/lib/Math.sol', 'revert Odd(a', 'revert Odd(a); return')
edit('renamed import', '/app/Vault.sol', 'Math.sol', 'Maths.sol')
