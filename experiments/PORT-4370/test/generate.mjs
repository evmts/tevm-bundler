/**
 * Random Solidity programs for differential testing. Each has four files that exercise what decides
 * an interface: inheritance, overloads, overriding, libraries, `using for`, operators, function
 * pointers, `super`, modifiers, shadowing, dead code and NatSpec. Most programs compile.
 */

/** @param {number} seed */
export const createRandom = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const int = (/** @type {number} */ n) => Math.floor(next() * n)
	return {
		int,
		chance: (/** @type {number} */ p) => next() < p,
		/** @template T @param {readonly T[]} list @returns {T} */
		pick: (list) => /** @type {T} */ (list[int(list.length)]),
	}
}

/** @typedef {{ name: string, value: string, reference?: boolean, key?: boolean }} T */
/** @typedef {{ path: string, params: T[] }} Signal */

/**
 * @param {number} seed
 * @returns {{ entry: string, files: Record<string, string> }}
 */
export const generateProgram = (seed) => {
	const r = createRandom(seed)
	let id = 0
	const fresh = (/** @type {string} */ prefix) => `${prefix}${id++}`

	/** @type {T[]} */
	const plain = [
		{ name: 'uint256', value: '1', key: true },
		{ name: 'uint8', value: '2', key: true },
		{ name: 'int64', value: '-3', key: true },
		{ name: 'address', value: 'address(1)', key: true },
		{ name: 'address payable', value: 'payable(address(2))' },
		{ name: 'bool', value: 'true', key: true },
		{ name: 'bytes32', value: 'bytes32(0)', key: true },
		{ name: 'bytes4', value: 'bytes4(0)', key: true },
		{ name: 'string', value: '"s"', reference: true },
		{ name: 'bytes', value: 'bytes("b")', reference: true },
		{ name: 'Id', value: 'Id.wrap(7)', key: true },
		{ name: 'Mode', value: 'Mode.On', key: true },
		{ name: 'IToken', value: 'IToken(address(3))', key: true },
		{ name: 'Point', value: 'Point(1, Id.wrap(2))', reference: true },
		{ name: 'Lib.Kind', value: 'Lib.Kind.A', key: true },
		{ name: 'Lib.Box', value: 'Lib.Box(address(4), Mode.Off)', reference: true },
	]
	/** @returns {T} */
	const type = () => {
		const base = r.pick(plain)
		if (r.chance(0.15)) return { name: `${base.name}[]`, value: `new ${base.name}[](0)`, reference: true }
		return base
	}
	const types = (/** @type {number} */ max) => Array.from({ length: r.int(max + 1) }, type)
	const located = (/** @type {T} */ t, location = 'memory') => (t.reference ? `${t.name} ${location}` : t.name)
	const list = (/** @type {T[]} */ params, location = 'memory') =>
		params.map((t, i) => `${located(t, location)}${r.chance(0.8) ? ` a${i}` : ''}`).join(', ')
	const returns = () => {
		const list = types(2)
		return list.length > 0
			? ` returns (${list.map((t, i) => `${located(t)}${r.chance(0.6) ? ` r${i}` : ''}`).join(', ')})`
			: ''
	}
	const named = (/** @type {T[]} */ params) => params.map((t, i) => `${located(t)} a${i}`).join(', ')
	const values = (/** @type {T[]} */ params) => params.map((t) => t.value).join(', ')

	const word = () => r.pick(['Moves', 'the', 'token', "owner's", 'a * b', '"quoted"', 'x/y', 'end.'])
	const words = () => Array.from({ length: 1 + r.int(4) }, word).join(r.pick([' ', '  ']))
	const doc = (/** @type {string[]} */ extra = []) => {
		if (r.chance(0.45)) return ''
		const tag = r.pick(['@notice ', '@notice ', '', '@dev ', ...extra])
		if (tag.startsWith('@inheritdoc')) return `/// ${tag}\n`
		const lines = [`${tag}${words()}`, ...Array.from({ length: r.int(3) }, () => r.pick([words(), '', '  indented']))]
		return r.pick([
			() => `${lines.map((line) => `/// ${line}`).join('\n')}\n`,
			() => `/** ${lines.join('\n * ')} */\n`,
			() => `/**\n * ${lines.join('\n * ')}\n */\n`,
			() => `${lines.map((line) => `/// ${line}`).join('\n')}\n\n`,
			() => `/// earlier\n\n// plain\n/// ${lines[0]}\n`,
		])()
	}

	/** @type {Signal[]} */
	const errors = []
	/** @type {Signal[]} */
	const events = []
	const error = (/** @type {string} */ prefix = '') => {
		const params = types(2)
		const name = fresh('E')
		errors.push({ path: `${prefix}${name}`, params })
		return `${doc()}error ${name}(${list(params, '')});\n`.replace(/ {2,}a/g, ' a')
	}
	const event = (/** @type {string} */ prefix = '', name = fresh('Ev'), params = types(3)) => {
		events.push({ path: `${prefix}${name}`, params })
		const fields = params.map((t, i) => `${t.name}${r.chance(0.3) ? ' indexed' : ''}${r.chance(0.8) ? ` a${i}` : ''}`)
		return `${doc()}event ${name}(${fields.join(', ')})${r.chance(0.06) ? ' anonymous' : ''};\n`
	}

	/** Internal functions callable from anywhere, by qualified name. @type {{ path: string, params: T[] }[]} */
	const callable = []
	/** @param {string[]} local further statements valid in this scope */
	const statement = (local = []) => {
		const e = r.pick(errors)
		const v = r.pick(events)
		const c = callable.length > 0 ? r.pick(callable) : undefined
		return r.pick([
			() => `if (block.timestamp > 1) revert ${e.path}(${values(e.params)});`,
			() => `require(block.number > 1, ${e.path}(${values(e.params)}));`,
			() => `emit ${v.path}(${values(v.params)});`,
			() => (c ? `${c.path}(${values(c.params)});` : ''),
			() => (c ? `{ uint256 ${fresh('v')} = 1; ${c.path}(${values(c.params)}); }` : ''),
			() => `{ uint256 n = 5; n.grow(); }`,
			() => `Id.wrap(1).check();`,
			() => `{ Point memory p = Point(1, Id.wrap(2)); p.id.check(); p.shift(2); }`,
			() => `Id.wrap(1) + Id.wrap(2);`,
			() => `{ function (uint256) internal fp = Lib.pointed; fp(1); }`,
			() => `bytes4 ${fresh('s')} = ${e.path}.selector;`,
			() => `assembly { let x := add(1, 2) }`,
			() => `for (uint256 i = 0; i < 2; i++) { if (i == 1) continue; }`,
			() =>
				`try IToken(address(9)).total() returns (uint256 t) { t; } catch Error(string memory why) { why; } catch {}`,
			() => (local.length > 0 ? r.pick(local) : ''),
		])()
	}
	const body = (/** @type {string[]} */ local = []) =>
		`{ ${Array.from({ length: r.int(3) }, () => statement(local)).join(' ')} }`

	// types.sol
	let typesFile = `type Id is uint96;\nenum Mode { Off, On }\nstruct Point { uint256 x; Id id; }\nuint256 constant SIZE = 2 * 3;\n`
	for (let i = 0; i < 2; i++) typesFile += error() + event()
	typesFile += `using { add as +, check } for Id global;\n`
	typesFile += `interface IToken { ${doc()}function total() external view returns (uint256); ${event('IToken.')} ${error('IToken.')} }\n`
	typesFile = typesFile
		.replaceAll('Lib.Kind', 'uint8')
		.replaceAll('Lib.Box[]', 'Point[]')
		.replaceAll('Lib.Box', 'Point')
	for (const s of [...errors, ...events]) {
		s.params = s.params.map((t) => {
			const array = t.name.endsWith('[]')
			if (t.name.startsWith('Lib.Kind'))
				return array ? { name: 'uint8[]', value: 'new uint8[](0)' } : { name: 'uint8', value: '2' }
			if (t.name.startsWith('Lib.Box'))
				return array ? { name: 'Point[]', value: 'new Point[](0)' } : { name: 'Point', value: 'Point(1, Id.wrap(2))' }
			return t
		})
	}

	const [signal] = /** @type {[Signal]} */ (errors)
	typesFile += `function add(Id a, Id b) pure returns (Id) { ${r.chance(0.5) ? `if (Id.unwrap(a) > 5) revert ${signal.path}(${values(signal.params)});` : ''} return Id.wrap(Id.unwrap(a) + Id.unwrap(b)); }\n`
	typesFile += `function check(Id a) { ${r.chance(0.5) ? `if (Id.unwrap(a) > 5) revert ${signal.path}(${values(signal.params)});` : 'a;'} }\n`

	// lib.sol
	let library = `${doc()}library Lib {\nusing Lib for uint256; using Lib for Point;\nenum Kind { A, B }\nstruct Box { address who; Mode mode; }\n`
	library += `uint256 internal constant LIMIT = 9; ${r.chance(0.3) ? 'uint256 public constant OPEN = 4;' : ''}\n`
	library += error('Lib.') + event('Lib.') + event('Lib.') + error('Lib.')
	library += `function grow(uint256 n) internal ${body()}\nfunction grow(uint256 n, uint256 by) internal ${body()}\n`
	library += `function shift(Point memory p, uint256 by) internal ${body()}\nfunction pointed(uint256 n) internal ${body()}\n`
	for (let i = 0; i < 3; i++) {
		const params = types(2)
		const name = r.chance(0.3) ? 'same' : fresh('f')
		if (callable.some((c) => c.path === `Lib.${name}`)) continue
		library += `function ${name}(${named(params)}) internal ${body()}\n`
		callable.push({ path: `Lib.${name}`, params })
	}
	library += `${doc()}function ${fresh('pub')}(${list(types(2))}) public view${returns()} {}\n`
	library += `${doc()}function ${fresh('store')}(Box storage b) public view returns (uint256) {}\nfunction ${fresh('mut')}(uint256 a) public ${body()}\n}\n`

	// base.sol
	/** @type {{ name: string, signature: string, overrides: string[] }[]} */
	const virtuals = []
	const mapped = () =>
		`mapping(${r.pick(plain.filter((t) => t.key)).name}${r.chance(0.4) ? ' owner' : ''} => ${r.chance(0.4) ? `mapping(uint256 => ${type().name})` : type().name}${r.chance(0.3) ? ' amount' : ''})`
	const variable = () =>
		`${doc()}${r.pick([() => type().name, mapped, () => `${r.pick(plain).name}[SIZE]`, () => `Point[2][]`])()} ${r.pick(['public', 'public', 'internal', 'private'])} ${fresh('s')};\n`
	const chain = r.chance(0.5)
	/** `root` is declared by an interface and implemented by both bases, which makes a diamond. */
	const root = (/** @type {string} */ name) =>
		`${doc(['@inheritdoc IRoot'])}function root(uint256 n) public virtual override ${body(name === 'Beta' && chain ? ['super.root(n);'] : [])}\n`
	const base = (/** @type {string} */ name, /** @type {string} */ parents) => {
		let text = `${doc()}abstract contract ${name}${parents} {\nusing Lib for *;\n${error(`${name}.`)}${event(`${name}.`)}${variable()}${variable()}`
		text += `modifier guard${name}(uint256 n) virtual { if (n > 2) { ${statement()} } _; }\n`
		if (r.chance(0.5)) text += `${doc()}constructor() { ${statement()} }\n`
		text += `function _hook${name}(uint256 n) internal virtual ${body()}\n`
		const own = Array.from({ length: 2 }, () => ({ name: fresh('v'), params: types(2) }))
		for (const f of own) {
			text += `${doc()}function ${f.name}(${named(f.params)}) public virtual guard${name}(1) ${body([`_hook${name}(1);`])}\n`
			virtuals.push({ name: f.name, signature: named(f.params), overrides: [name] })
		}
		return `${text}${root(name)}}\n`
	}
	const bases = `interface IRoot { ${doc()}function root(uint256 n) external; }\n${base('Alpha', ' is IRoot')}${base('Beta', chain ? ' is Alpha' : ' is IRoot')}`

	// entry.sol
	const parents = [...(r.chance(0.4) ? ['IRoot'] : []), ...r.pick([['Alpha', 'Beta'], ['Beta'], ['Alpha']])]
	let entry = `${doc()}contract Main is ${parents.join(', ')}${r.chance(0.4) ? ', IToken' : ''} {\n`
	const header = entry
	const inherits = (/** @type {string} */ name) =>
		header.includes(name) || (name === 'Alpha' && header.includes('Beta') && chain)
	if (r.chance(0.6)) entry += `using Lib for uint256; using Lib for Point;\n`
	else entry += `using Lib for *;\n`
	entry +=
		error('Main.') +
		event('Main.') +
		event('Main.', 'Moved', [{ name: 'uint256', value: '1' }]) +
		event('Main.', 'Moved', [{ name: 'address', value: 'address(1)' }]) +
		variable() +
		variable() +
		variable()
	events.splice(events.length - 2, 2)
	entry += `${doc()}constructor(${list(types(2))}) ${r.chance(0.3) ? 'payable ' : ''}${body()}\n`
	if (header.includes('IToken'))
		entry += `${doc(['@inheritdoc IToken'])}function total() external view returns (uint256) { return 1; }\n`
	for (const v of virtuals) {
		if (!inherits(/** @type {string} */ (v.overrides[0])) || r.chance(0.5)) continue
		const call = `super.${v.name}(${v.signature
			.split(', ')
			.filter(Boolean)
			.map((p) => p.split(' ').at(-1))
			.join(', ')});`
		entry += `${doc([`@inheritdoc ${v.overrides[0]}`])}function ${v.name}(${v.signature}) public override { ${r.chance(0.5) ? call : ''} ${statement()} }\n`
	}
	if (inherits('Alpha') && r.chance(0.5))
		entry += `function _hookAlpha(uint256 n) internal override ${body(['super._hookAlpha(1);'])}\n`
	if (parents.length > 1 || r.chance(0.5)) {
		const n = r.pick(['n', 'n', 'm'])
		const overridden = parents.length > 1 ? `(${parents.join(', ')})` : ''
		entry += `${doc(['@inheritdoc IRoot'])}function root(uint256 ${n}) public override${overridden} ${body([`super.root(${n});`])}\n`
	}
	for (const signature of ['uint256 a', 'address a', 'uint256 a, bool b']) {
		if (r.chance(0.6))
			entry += `${doc()}function over(${signature}) external${r.pick(['', ' payable'])}${returns()} ${body()}\n`
	}
	entry += `function _unused(uint256 n) internal ${body()}\nfunction _private(uint256 n) private ${body()}\n`
	entry += `${doc()}function run(uint256 total) external { ${statement(['_private(total);', 'over;'.slice(5)])} ${statement(['_private(total);'])} }\n`
	if (r.chance(0.3)) entry += `receive() external payable ${body()}\n`
	if (r.chance(0.3)) entry += `fallback(bytes calldata) external returns (bytes memory) ${body()}\n`
	entry += '}\n'
	if (r.chance(0.3))
		entry += `interface class is IToken { ${doc()}function extra(Point calldata p, Id[3] calldata ids) external; }\n`

	const pragma = `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.${20 + r.int(10)};\n`
	const imports = r.pick(['import "./types.sol";\nimport "./lib.sol";\n', 'import "./lib.sol";\n'])
	return {
		entry: '/fuzz/entry.sol',
		files: {
			'/fuzz/types.sol': pragma + typesFile,
			'/fuzz/lib.sol': `${pragma}import "./types.sol";\n${library}`,
			'/fuzz/base.sol': `${pragma}import "./lib.sol";\n${bases}`,
			'/fuzz/entry.sol': `${pragma}${imports}${r.pick(['import "./base.sol";', 'import { Alpha, Beta, IRoot } from "./base.sol";'])}\n${entry}`,
		},
	}
}
