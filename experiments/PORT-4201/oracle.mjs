/** Checks verdicts against solc. A `same` verdict for an entry whose ABI or userdoc changed is a stale module. */
import { solc } from './bundle.mjs'

/** Deterministic random numbers in [0, 1). @param {number} seed */
export const random = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/**
 * @param {Record<string, string>} sources Text by absolute path @param {string[]} entries
 * @returns {{ errors: string[], output: Map<string, string> }}
 */
export const truth = (sources, entries) => {
	const input = {
		language: 'Solidity',
		sources: Object.fromEntries(Object.entries(sources).map(([file, content]) => [file, { content }])),
		settings: { outputSelection: Object.fromEntries(entries.map((entry) => [entry, { '*': ['abi', 'userdoc'] }])) },
	}
	const result = JSON.parse(solc.compile(JSON.stringify(input)))
	const errors = (result.errors ?? []).filter((e) => e.severity === 'error').map((e) => e.formattedMessage)
	return {
		errors,
		output: new Map(errors.length ? [] : entries.map((entry) => [entry, JSON.stringify(result.contracts[entry])])),
	}
}

const pragma = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.28;\n'

/**
 * A small project in which nearly every name is reused: overloads, overrides, `super`, attached library functions,
 * aliases, function pointers, shadowing locals, user-defined operators, and errors and events in several scopes.
 * Every body is a list of statements, so a mutation replaces statements and the project still compiles.
 * @param {() => number} next
 */
export const denseProject = (next) => {
	const pick = (/** @type {readonly string[]} */ items) => items[Math.floor(next() * items.length)]
	const usePointers = next() < 0.3
	const useOperators = next() < 0.2
	const inert = [
		'n = n + 1;',
		'n = n * 2 + 3;',
		'if (n > 4) n = 5;',
		'/* revert E0(); */',
		'n = bytes("revert E1();").length;',
		'{ uint256 other = n; n = other; }',
	]
	const leaks = [
		'revert E0();',
		'revert E1(n);',
		'revert L0.X();',
		'revert L1.X(n);',
		'require(n > 1, E0());',
		'emit L0.V(n);',
		'emit L1.V(true);',
		'n = uint32(E0.selector);',
		'n = uint32(L0.X.selector);',
	]
	const library = ['L0.f(n);', 'L1.f(n);', 'L0.f(true);', 'L0.h(n);', 'L1.k();', ...leaks]
	const internal = [
		'g(n);',
		'g(true);',
		'only();',
		'n.f();',
		'n.h();',
		'Renamed.k();',
		'free(n);',
		'revert Alias();',
		'{ uint256 only = n; n = only; }',
		'this.pub();',
		...library,
	]
	const pointers = [
		'{ function() internal p = only; p(); }',
		'{ function() internal p = quiet; p(); }',
		'{ function() internal p; n = 1; }',
		'stored();',
		'stored = only;',
		'stored = quiet;',
	]
	const operators = ['T.wrap(1) + T.wrap(2);', 'T.wrap(1) - T.wrap(2);']
	/** Statements that name the same things but resolve or behave differently. Random edits rarely produce these pairs. */
	const lookalikes = [
		['L0.f(n);', 'L0.f(true);', 'library'],
		['revert E0();', 'n = uint32(E0.selector);', 'free'],
		['L0.X.selector;', 'revert L0.X();', 'free'],
		['g(n);', 'g(true);', 'contract'],
		['{ function() internal E0 = quiet; } revert E0();', '{ function() internal E0 = quiet; E0(); }', 'pointer'],
		['{ function() internal p = only; p(); }', '{ function() internal p = only; }', 'pointer'],
		['stored = only;', 'stored = only; stored();', 'pointer'],
		...(useOperators ? [['T.wrap(1) + T.wrap(2);', 'T.wrap(1) - T.wrap(2);', 'operator']] : []),
	]
	const fits = (/** @type {string} */ need, /** @type {string} */ pool) => {
		const isContract = pool === 'contract' || pool === 'derived'
		if (need === 'pointer') return isContract && usePointers
		if (need === 'contract') return isContract
		if (need === 'operator') return pool === 'contract'
		return need === 'free' || pool === 'library' || isContract
	}
	/** @type {Record<string, string[]>} */
	const pools = {
		library: [...inert, ...library],
		leaf: [...inert, ...leaks],
		free: [...inert, ...leaks.filter((s) => !s.startsWith('emit'))],
		contract: [...inert, ...internal, ...(usePointers ? pointers : []), ...(useOperators ? operators : [])],
		derived: [...inert, ...internal, 'super.g(n);', 'Base.g(n);', ...(usePointers ? pointers : [])],
	}
	/** @type {Record<string, string>} */
	const slots = {
		'L0.f': 'library',
		'L0.f2': 'leaf',
		'L0.h': 'library',
		'L1.f': 'leaf',
		'L1.k': 'library',
		free: 'free',
		plus: 'free',
		minus: 'free',
		'B.g': 'contract',
		'B.g2': 'contract',
		'B.only': 'contract',
		'B.quiet': 'contract',
		'B.pub': 'contract',
		'B.guard': 'contract',
		'M.g': 'derived',
		'M.ctor': 'derived',
		'E.run': 'derived',
		'Other.run': 'contract',
	}
	/** @type {Record<string, string[]>} */
	const bodies = {}
	for (const [slot, pool] of Object.entries(slots)) {
		bodies[slot] = Array.from({ length: Math.floor(next() * 3) }, () => pick(next() < 0.7 ? inert : pools[pool]))
	}
	/** @type {[string, number, string] | undefined} */
	let planted
	if (next() < 0.6) {
		const slot = pick(Object.keys(slots))
		const pool = slots[slot]
		const pairs = lookalikes.filter(([, , need]) => fits(need, pool))
		if (pairs.length) {
			const pair = pairs[Math.floor(next() * pairs.length)]
			const flip = next() < 0.5 ? 1 : 0
			bodies[slot].unshift(pair[flip])
			planted = [slot, 0, pair[1 - flip]]
		}
	}
	const render = () => {
		const b = (/** @type {string} */ slot) =>
			`{ ${slot === 'M.ctor' || slot.startsWith('B.only') || ['B.quiet', 'B.pub', 'B.guard', 'E.run', 'Other.run', 'B.g2', 'L0.f2', 'L1.k'].includes(slot) ? 'uint256 n = 1; ' : ''}${bodies[slot].join('\n ')}\n }`
		return {
			'lib.sol': `${pragma}error E0(); error E1(uint256 n);
library L0 { error X(); event V(uint256 n);
 function f(uint256 n) internal ${b('L0.f')}
 function f(bool) internal ${b('L0.f2')}
 function h(uint256 n) internal ${b('L0.h')} }
library L1 { error X(uint256 n); event V(bool b);
 function f(uint256 n) internal ${b('L1.f')}
 function k() internal ${b('L1.k')} }
function free(uint256 n) ${b('free').replace('{', '{ L0; ')}
${
	useOperators
		? `type T is uint256; using {plus as +, minus as -} for T global;
function plus(T a, T) pure returns (T) { uint256 n = 1; ${bodies.plus.filter((s) => !s.includes('emit')).join(' ')} return a; }
function minus(T a, T) pure returns (T) { uint256 n = 1; ${bodies.minus.filter((s) => !s.includes('emit')).join(' ')} return a; }`
		: ''
}
`,
			'base.sol': `${pragma}import {L0, L1, L1 as Renamed, E0, E0 as Alias, E1, free${useOperators ? ', T' : ''}} from "./lib.sol";
abstract contract Base { using L0 for uint256;
 ${usePointers ? 'function() internal stored;' : ''}
 modifier guard() ${b('B.guard').replace(/\n }$/, '\n _; }')}
 function g(uint256 n) internal virtual ${b('B.g')}
 function g(bool) internal ${b('B.g2')}
 function only() internal ${b('B.only')}
 function quiet() internal ${b('B.quiet')}
 function pub() public ${b('B.pub')} }
contract Other is Base { using L0 for uint256; function run() external ${b('Other.run')} }
`,
			'entry.sol': `${pragma}import {Base} from "./base.sol";
import {L0, L1, L1 as Renamed, E0, E0 as Alias, E1, free} from "./lib.sol";
contract Mid is Base { using L0 for uint256; constructor() ${b('M.ctor')}
 function g(uint256 n) internal override ${b('M.g')} }
contract Entry is Mid { using L0 for uint256; function run() external guard ${b('E.run')} }
`,
		}
	}
	const mutate = () => {
		const slot = pick(Object.keys(slots))
		const pool = pools[slots[slot]]
		const body = bodies[slot]
		const at = Math.floor(next() * (body.length + 1))
		if (planted) {
			const [where, index, other] = planted
			bodies[where][index] = other
			planted = undefined
			return
		}
		if (next() < 0.25 && body.length) body.splice(Math.min(at, body.length - 1), 1)
		else if (next() < 0.5 && body.length) body[Math.min(at, body.length - 1)] = pick(pool)
		else body.splice(at, 0, pick(pool))
		if (body.length > 4) body.shift()
	}
	return { render, mutate }
}

/**
 * Edits whose effect on the ABI a purely name-based reading gets wrong. `leaks` is what solc reports for the pair.
 * @type {{ name: string, around: (body: string) => string, before: string, after: string, leaks: boolean }[]}
 */
export const tricky = [
	['selector of an error is not a use', '', 'revert E0();', 'E0.selector;', true],
	[
		'local shadows an error',
		'function quiet() internal {}',
		'{ function() internal E0 = quiet; } revert E0();',
		'{ function() internal E0 = quiet; E0(); }',
		true,
	],
	[
		'overload chosen by a literal',
		'function f(uint8) internal {} function f(bool) internal { revert E0(); }',
		'f(1);',
		'f(true);',
		true,
	],
	[
		'reference to a leaking function',
		'function loud() internal { revert E0(); }',
		'',
		'function() internal p = loud; p;',
		true,
	],
	[
		'call of a pointer that already leaks',
		'function loud() internal { revert E0(); }',
		'function() internal p = loud; p;',
		'function() internal p = loud; p();',
		false,
	],
	[
		'error thrown two calls away',
		'function a() internal { b(); } function b() internal { revert E0(); }',
		'',
		'a();',
		true,
	],
	['unreachable statement still counts', '', '', 'if (false) revert E0();', true],
	['error passed to require', '', 'require(true);', 'require(true, E0());', true],
	['event of another library', '', '', 'emit L.V();', true],
	[
		'error name inside a comment and a string',
		'',
		'',
		'/* revert E0(); */ string memory s = "revert E0();"; s;',
		false,
	],
	['external call hides the callee errors', 'function pub() public { revert E1(); }', '', 'this.pub();', false],
	['operator bound to a leaking function', '', 'T.wrap(1) + T.wrap(2);', 'T.wrap(1) - T.wrap(2);', true],
].map(([name, members, before, after, leaks]) => ({
	name: /** @type {string} */ (name),
	before: /** @type {string} */ (before),
	after: /** @type {string} */ (after),
	leaks: /** @type {boolean} */ (leaks),
	around: (body) =>
		`${pragma}error E0(); error E1(); library L { event V(); }
type T is uint8; using {plus as +, minus as -} for T global;
function plus(T a, T) pure returns (T) { return a; }
function minus(T, T) pure returns (T) { revert E1(); }
contract C { ${members} function run() external { ${body} } }
`.replace(.../** @type {string} */ (before.includes('T.wrap') ? [/$^/, ''] : [/type T[\s\S]*(?=contract C)/, ''])),
}))

/** @param {typeof import('./engine.mjs').createImpactGraph} create @param {typeof tricky[number]} pair */
export const judge = (create, { around, before, after }) => {
	const file = '/c.sol'
	let code = around(before)
	const graph = create({ files: { read: (path) => (path === file ? code : undefined) } })
	graph.track(file)
	const a = truth({ [file]: code }, [file])
	code = around(after)
	const verdict = graph.update([file]).get(file)?.verdict ?? 'same'
	const b = truth({ [file]: code }, [file])
	return { errors: [...a.errors, ...b.errors], differs: a.output.get(file) !== b.output.get(file), verdict }
}
