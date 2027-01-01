'use strict'
/**
 * Writes a seeded Solidity project to disk and returns the module graph that is correct by construction.
 * The expected graph comes from what the generator placed, not from scanning, so it is an oracle
 * that needs neither the engine under test nor a native addon.
 */
const fs = require('fs')
const path = require('path')

/** Small deterministic generator (mulberry32). */
const random = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = Math.imul(state ^ (state >>> 15), state | 1)
		t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const below = (n) => Math.floor(next() * n)
	return { below, chance: (p) => next() < p, pick: (list) => list[below(list.length)] }
}

const hex = (value, width) => value.toString(16).padStart(width, '0')

/** Path text as it appears between the quotes of an import, with a random mix of legal escapes. */
const spell = (value, quote, rng, adverse) => {
	let out = ''
	for (const char of value) {
		const code = char.codePointAt(0)
		const bytes = () => Array.from(Buffer.from(char), (byte) => `\\x${hex(byte, 2)}`).join('')
		if (code > 0x7e) out += code <= 0xffff && rng.chance(0.5) ? `\\u${hex(code, 4)}` : bytes()
		else if (char === quote || char === '\\') out += `\\${char}`
		else if (adverse && rng.chance(0.02)) out += rng.chance(0.5) ? bytes() : `\\u${hex(code, 4)}`
		else out += char
		if (adverse && rng.chance(0.01)) out += '\\\n'
	}
	return out
}

/** The literal body a correct rewrite must contain. */
const spellResolved = (value, quote) =>
	Array.from(Buffer.from(value), (byte) => {
		const char = String.fromCharCode(byte)
		if (byte < 0x20 || byte > 0x7e) return `\\x${hex(byte, 2)}`
		return char === quote || char === '\\' ? `\\${char}` : char
	}).join('')

const DECOYS = [
	'// import "./decoy.sol";',
	'/* import {A} from "./decoy.sol"; */',
	'/// @dev an important note, don\'t import "./decoy.sol"',
	"/* it's \" unbalanced import './decoy.sol'; */",
	'/**\n * import "./decoy.sol";\n */',
]

const trivia = (rng, adverse) => {
	if (!adverse || rng.chance(0.7)) return ' '
	return rng.pick(['  ', '\n\t', ' /* from "./decoy.sol" */ ', ' // import "./decoy.sol";\n', '\r\n'])
}

const body = (name, size, rng) => {
	const lines = [`contract ${name} {`, '\tuint256 internal importance;']
	let length = 0
	for (let i = 0; length < size; i++) {
		const line = rng.pick([
			`\t/// @notice Function ${i} moves an important amount.\n\tfunction f${i}(uint256 a) public pure returns (uint256) { return a / 2 + ${i}; }`,
			`\tstring internal constant S${i} = 'import "./decoy.sol"; // not a comment';`,
			`\tstring internal constant Q${i} = "it's \\"quoted\\" /* text";`,
			`\tfunction g${i}() public pure returns (uint256 r) { assembly { r := add(${i}, 1) } }`,
			`\t// Balances stay below 2**128, see the docs for the reason behind this limit and its history.`,
		])
		lines.push(line)
		length += line.length
	}
	lines.push('}')
	return lines.join('\n')
}

/** Areas a module can live in, and how another module can name it. */
const AREAS = [
	{ name: 'src', disk: 'src', id: 'src', prefix: 'src/' },
	{ name: 'remapped', disk: 'deps/token', id: 'deps/token', prefix: '@token/' },
	{ name: 'nested', disk: 'deps/token-v2', id: 'deps/token-v2', prefix: '@token/v2/' },
	{ name: 'linked', disk: 'deps/.real', id: 'deps/linked', prefix: 'linked/' },
	{ name: 'package', disk: 'node_modules/@scope/pkg', id: 'node_modules/@scope/pkg', prefix: '@scope/pkg/' },
	{ name: 'store', disk: '.store/pkg@1/pkg', id: '.store/pkg@1/pkg', prefix: 'stored/' },
	{ name: 'library', disk: 'vendor/math', id: 'vendor/math', prefix: 'math/' },
]
const FOLDERS = ['', 'a', 'a/b', 'interfaces', 'with space']
const ODD_FOLDERS = ['caf\u00e9', '\u6587\u66f8/\ud83d\udce6', "it's"]

/**
 * @param {{root: string, seed: number, modules: number, size?: number, fanout?: number, adverse?: boolean, links?: boolean}} options
 *   `root` must be an existing real path. `size` is the approximate body size of one module in bytes.
 *   `links: false` leaves out the package that `node_modules` only links to, as pnpm does.
 */
const createProject = ({ root, seed, modules: count, size = 600, fanout = 3, adverse = true, links = true }) => {
	const rng = random(seed)
	const areas = links ? AREAS : AREAS.filter(({ name }) => name !== 'store')
	const modules = []
	for (let i = 0; i < count; i++) {
		const area = i === 0 ? AREAS[0] : rng.pick(areas)
		const folder = rng.pick(adverse ? FOLDERS.concat(ODD_FOLDERS) : FOLDERS)
		const inner = path.posix.join(folder, `M${i}.sol`)
		modules.push({
			area,
			inner,
			id: `${root}/${area.id}/${inner}`,
			disk: `${root}/${area.disk}/${inner}`,
			name: `M${i}`,
		})
	}
	const specifierFor = (from, to) => {
		const local = path.posix.relative(path.posix.dirname(from.id), to.id)
		// A relative path between areas is legal when neither side sits behind a link.
		const near = from.area === to.area || (from.area.name !== 'linked' && to.area.name !== 'linked')
		if (near && rng.chance(0.5)) return local.startsWith('../') ? local : `./${local}`
		return to.area.prefix + to.inner
	}
	const expected = {}
	// Each module imports the next one, so every module is reachable and `fanout: 1` gives one deep chain.
	modules.forEach((module, i) => {
		const targets = i + 1 < count ? [modules[i + 1]] : []
		for (let n = rng.below(fanout); n > 0; n--) targets.push(rng.pick(modules))
		const chunks = ['// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n']
		const rewritten = chunks.slice()
		const importedIds = []
		const both = (text) => {
			chunks.push(text)
			rewritten.push(text)
		}
		const late = adverse && rng.chance(0.2)
		if (late) both(`${body(module.name, size, rng)}\n`)
		for (const target of targets) {
			const specifier = specifierFor(module, target)
			if (adverse && rng.chance(0.4)) both(`${rng.pick(DECOYS)}\n`)
			const quote = rng.chance(0.7) ? '"' : "'"
			const gap = () => trivia(rng, adverse)
			const alias = `N${importedIds.length}`
			const [before, after] = rng.pick([
				[`import${gap()}`, `${adverse ? gap() : ''};`],
				[`import${gap()}`, `${gap()}as${gap()}${alias};`],
				[`import${gap()}*${gap()}as${gap()}${alias}${gap()}from${gap()}`, ';'],
				[`import${gap()}{${target.name}${gap()}as${gap()}${alias}}${gap()}from${gap()}`, `${adverse ? gap() : ''};`],
				[`import {${target.name}, ${target.name} as ${alias}x} from `, ';'],
			])
			chunks.push(before, quote, spell(specifier, quote, rng, adverse), quote, after)
			rewritten.push(before, quote, spellResolved(target.id, quote), quote, after)
			both(adverse && rng.chance(0.2) ? ' ' : '\n')
			importedIds.push(target.id)
		}
		if (!late) both(`${body(module.name, size, rng)}\n`)
		if (adverse && rng.chance(0.3)) both(rng.pick(['// important', '/* import */\n', '// import "./decoy.sol";']))
		const rawCode = chunks.join('')
		fs.mkdirSync(path.dirname(module.disk), { recursive: true })
		fs.writeFileSync(module.disk, rawCode)
		expected[module.id] = { id: module.id, code: rewritten.join(''), rawCode, importedIds }
	})
	for (const directory of ['deps', 'node_modules', 'vendor']) fs.mkdirSync(`${root}/${directory}`, { recursive: true })
	for (const area of AREAS) fs.mkdirSync(`${root}/${area.disk}`, { recursive: true })
	fs.symlinkSync('.real', `${root}/deps/linked`)
	fs.symlinkSync('../.store/pkg@1/pkg', `${root}/node_modules/stored`)

	const entry = modules[0].id
	const graph = {}
	for (const queue = [entry]; queue.length > 0; ) {
		const id = queue.pop()
		if (graph[id] !== undefined) continue
		graph[id] = expected[id]
		queue.push(...expected[id].importedIds)
	}
	return {
		entry,
		code: expected[entry].rawCode,
		remappings: [
			['src/', `${root}/src/`],
			['@token/', `${root}/deps/token`],
			['linked/', `${root}/deps/linked/`],
			['@token/v2/', `${root}/deps/token-v2`],
		],
		libs: [`${root}/vendor`],
		expected: graph,
	}
}

/** Order-independent text of a graph, so results from different engines compare byte for byte. */
const canonical = (graph) =>
	JSON.stringify(
		Object.keys(graph)
			.sort()
			.map((key) => [key, graph[key].id, graph[key].code, graph[key].rawCode, graph[key].importedIds]),
	)

module.exports = { createProject, canonical, random }
