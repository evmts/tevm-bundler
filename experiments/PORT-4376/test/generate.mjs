/**
 * Seeded generator of valid Solidity projects that lean on everything the front end has to get right: user-defined
 * types in odd positions, overloads, inheritance, accessor rules, NatSpec shapes, aliased imports and errors or events
 * that only arrive through library code.
 */

/** @param {number} seed */
const random = (seed) => {
	let s = seed >>> 0
	const next = () => {
		s = (s + 0x9e3779b9) >>> 0
		let z = s
		z = Math.imul(z ^ (z >>> 16), 0x85ebca6b)
		z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35)
		return (z ^ (z >>> 16)) >>> 0
	}
	const below = (/** @type {number} */ n) => next() % n
	return {
		below,
		chance: (/** @type {number} */ percent) => below(100) < percent,
		pick: /** @template T @param {readonly T[]} list @returns {T} */ (list) =>
			/** @type {T} */ (list[below(list.length)]),
	}
}

const VALUE = ['uint', 'uint8', 'int', 'int96', 'bool', 'address', 'address payable', 'bytes4', 'bytes32']

/** @param {number} seed @returns {Record<string, string>} file name to source; `Main.sol` is the entry */
export const generate = (seed) => {
	const r = random(seed)
	const doc = (/** @type {string} */ pad) =>
		r.pick([
			'',
			'',
			`${pad}/// plain ${r.below(9)}\n`,
			`${pad}/// @notice one\n${pad}/// two  \n`,
			`${pad}/** @dev x\n${pad} * @notice  block ${r.below(9)}\n${pad} *\n${pad} * tail\n${pad} */\n`,
			`${pad}/**\n${pad}   bare\n${pad} */\n`,
			`${pad}//// banner\n`,
			`${pad}/// lost\n${pad}/* c */ /** kept */\n`,
		])

	const lib = [
		'struct Pair { uint a; address payable b; }',
		`struct Deep { Pair p; ${r.pick(VALUE)} v; uint[${1 + r.below(4)}][] grid; string s; }`,
		'enum Mode { Off, On }',
		'type Id is bytes32;',
		`uint constant SIZE = ${1 + r.below(3)} * 2 + 1;`,
		`${doc('')}error Loose(Id id);`,
		`${doc('')}event Loud(Mode indexed mode, Pair pair);`,
		'library Lib {',
		'  enum State { A, B }',
		'  struct Box { State state; mapping(uint => Pair) m; }',
		`  uint internal constant WIDE = SIZE ${r.pick(['+', '*', '-'])} 1;`,
		'  error Bad(State state, uint at);',
		'  event Moved(Id indexed id);',
		'  function guard(uint a) internal pure { if (a > 7) revert Bad(State.A, a); }',
		'  function chain(uint a) internal pure returns (uint) { guard(a); return a; }',
		'  function shout(address who) internal { emit Moved(Id.wrap(bytes32(uint(uint160(who))))); }',
		'  function seen(Box storage b, State s) external view returns (State) { return b.state == s ? s : b.state; }',
		'  function look(Pair memory p, State s) public pure returns (Pair memory, State) { return (p, s); }',
		'  function idle() internal pure { revert Loose(Id.wrap(0)); }',
		'}',
		'interface IThing { function thing(uint a) external; }',
	].join('\n')

	const alias = r.pick(['plain', 'named', 'module'])
	const p = alias === 'module' ? 'T.' : ''
	const header =
		alias === 'plain'
			? 'import "./lib/Types.sol";'
			: alias === 'module'
				? 'import * as T from "./lib/Types.sol";'
				: "import {Pair, Deep, Mode, Id, SIZE, Loose, Loud, Lib, IThing} from './lib/Types.sol';"

	// solc evaluates a constant in an array length only when it is named without a module prefix.
	const size = alias === 'module' ? '4' : 'SIZE'
	const user = [`${p}Pair`, `${p}Deep`, `${p}Mode`, `${p}Id`, `${p}IThing`, `${p}Lib.State`]
	/** @returns {string} */
	const type = (depth = 0) => {
		if (depth < 2 && r.chance(25)) return `${type(depth + 1)}[${r.pick(['', '2', size])}]`
		return r.chance(45) ? r.pick(user) : r.chance(15) ? r.pick(['string', 'bytes']) : r.pick(VALUE)
	}
	const located = (/** @type {string} */ t, /** @type {string} */ where) =>
		/\]$|Pair$|Deep$|^string$|^bytes$/.test(t) ? `${t} ${where}` : t
	const params = (/** @type {string} */ where, /** @type {string} */ prefix) =>
		Array.from(
			{ length: r.below(4) },
			(_, i) => `${located(type(), where)}${r.chance(75) ? ` ${prefix}${i}` : ''}`,
		).join(', ')
	const stored = () => {
		const base = r.pick([...VALUE, `${p}Pair`, `${p}Mode`, `${p}Id`, `${p}IThing`, 'string', 'bytes'])
		const array = r.pick(['', '', '[]', '[3]', `[${size}][]`])
		return r.pick([
			`${base}${array}`,
			`mapping(${r.pick(['address who', 'uint', `${p}Mode`, `${p}Id id`])} => ${base}${array}${r.chance(40) ? ' out' : ''})`,
			`mapping(address => mapping(uint slot => ${base}))`,
		])
	}

	const count = 1 + r.below(4)
	/** @type {string[]} */
	const out = []
	/** @type {Set<number>} contracts that have a `hook`, declared or inherited */
	const hooked = new Set()
	for (let c = 0; c < count; c++) {
		const bases =
			c > 0 && r.chance(75) ? (c > 2 && hooked.size === 0 && r.chance(60) ? ['C0', `C${c - 1}`] : [`C${c - 1}`]) : []
		const abstract = r.chance(25)
		const body = []
		for (let i = r.below(4); i > 0; i--)
			body.push(`${doc('  ')}  ${stored()} ${r.pick(['public', 'public', 'internal', 'private'])} v${c}_${i};`)
		if (r.chance(30)) body.push(`  uint public constant K${c} = ${r.below(99)};`)
		if (r.chance(40)) body.push(`  struct Own${c} { ${p}Pair p; uint n; }\n  Own${c}[] public own${c};`)
		for (let i = r.below(4); i > 0; i--) {
			const f = `f${c}_${r.below(2)}`
			const call = r.pick([
				'',
				'',
				`${p}Lib.guard(1);`,
				`${p}Lib.chain(2);`,
				`revert ${p}Loose(${p}Id.wrap(0));`,
				`require(gasleft() > 1, ${p}Lib.Bad(${p}Lib.State.B, 2));`,
			])
			const line = `function ${f}(${params('memory', 'a')}, uint8[${i}] memory) public ${r.pick(['payable', '', 'virtual'])} { ${call} }`
			body.push(`${doc('  ')}  ${line.replace('(, ', '(')}`)
		}
		if (r.chance(35))
			body.push(
				`${doc('  ')}  function shout${c}() external { ${p}Lib.shout(msg.sender); emit ${p}Loud(${p}Mode.On, ${p}Pair(1, payable(msg.sender))); }`,
			)
		if (r.chance(50))
			body.push(
				`${doc('  ')}  event E${r.below(2)}(${r.pick(VALUE)}${r.chance(50) ? ' indexed' : ''} a${c}, ${type(2)} b)${r.chance(20) ? ' anonymous' : ''};`,
			)
		if (r.chance(40)) body.push(`${doc('  ')}  error Err${c}(${params('', 'e').replaceAll('  ', ' ')});`)
		const inherits = bases.some((b) => hooked.has(Number(b.slice(1))))
		if (inherits) hooked.add(c)
		if (bases.length < 2 && r.chance(60)) {
			hooked.add(c)
			body.push(
				`${doc('  ')}  function hook(uint ${r.pick(['a', 'a', 'b'])}) public virtual ${inherits ? 'override ' : ''}{}`,
			)
		}
		// A base with constructor parameters would oblige every derived contract to supply them.
		if (c === count - 1 && r.chance(60))
			body.push(`${doc('  ')}  constructor(${params('memory', 'c')}) ${r.pick(['', 'payable'])} {}`)
		out.push(
			`${doc('')}${abstract ? 'abstract ' : ''}contract C${c}${bases.length > 0 ? ` is ${bases.join(', ')}` : ''} {\n${body.join('\n')}\n}`,
		)
	}
	return {
		'Main.sol': `pragma solidity ^0.8.26;\n${header}\n${out.join('\n')}\n`,
		'lib/Types.sol': `pragma solidity >=0.8.20 <0.9.0;\n${lib}\n`,
	}
}
