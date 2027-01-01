'use strict'

// Seeded generator of Solidity sources and import graphs for the differential test.

const fs = require('node:fs')
const path = require('node:path')

// mulberry32
const createRandom = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const int = (limit) => Math.floor(next() * limit)
	return { int, chance: (p) => next() < p, pick: (items) => items[int(items.length)] }
}

// Text between tokens. Several forms contain things that look like imports or string delimiters.
const GAPS = [
	' ',
	'\n',
	'\r\n',
	'\t',
	'  ',
	'/* import "./no.sol"; */',
	"/* it's */",
	'/**/',
	'// import "./no.sol";\n',
	'// don\'t "stop\r\n',
	'/* é ✓ */',
	'// lone cr\r',
	'/* * / // */',
]

// Top-level items without imports. Each one is valid Solidity.
const ITEMS = [
	'pragma solidity ^0.8.20;',
	'contract A { string s = "import \'./no.sol\';"; }',
	'contract B { function f() public pure returns (uint) { return 1 / 2; } }',
	"library L { string constant S = 'a\\'; import \\\\'; }",
	'interface I { function important(uint imports) external; }',
	'uint constant import_ = 1;',
	'uint constant $import = 0x1234;',
	'contract H { bytes b = hex"41_42"; string u = unicode"é import ☃"; }',
	'function free(uint a) pure returns (uint) { return a; }',
	'error Broken(uint code);',
	'struct S { uint a; }',
	'enum E { X, Y }',
	'contract Q { /* { import } */ string s = "}{"; } // }\n',
]

const gap = (random) => {
	let text = random.pick(GAPS)
	while (random.chance(0.3)) text += random.pick(GAPS)
	return text
}
const optionalGap = (random) => (random.chance(0.5) ? gap(random) : '')

// Spells a path as a string literal, sometimes with escapes and line continuations.
const literal = (random, value) => {
	const quote = random.pick(['"', "'"])
	let text = ''
	for (const byte of Buffer.from(value)) {
		const char = String.fromCharCode(byte)
		if (byte > 0x7e || byte < 0x20 || random.chance(0.03)) text += `\\x${byte.toString(16).padStart(2, '0')}`
		else if (char === quote || char === '\\') text += `\\${char}`
		else if (random.chance(0.02)) text += `\\u${byte.toString(16).padStart(4, '0')}`
		else text += char
		if (random.chance(0.01)) text += random.pick(['\\\n', '\\\r\n'])
	}
	return quote + text + quote
}

const importStatement = (random, value) => {
	const g = () => gap(random)
	const o = () => optionalGap(random)
	const spelled = literal(random, value)
	switch (random.int(4)) {
		case 0:
			return `import${o()}${spelled}${o()};`
		case 1:
			return `import${o()}${spelled}${o()}as${g()}Alias${o()};`
		case 2:
			return `import${o()}*${o()}as${g()}from${g()}from${o()}${spelled}${o()};`
		default: {
			const names = ['A', '$b', 'from', '_c1'].slice(0, 1 + random.int(4))
			const list = names.map((name) => (random.chance(0.3) ? `${name}${g()}as${g()}X_${name.length}` : name))
			return `import${o()}{${o()}${list.join(`${o()},${o()}`)}${o()}}${o()}from${o()}${spelled}${o()};`
		}
	}
}

const source = (random, importPaths) => {
	const parts = importPaths.map((value) => importStatement(random, value))
	for (let i = random.int(4); i > 0; i--) parts.splice(random.int(parts.length + 1), 0, random.pick(ITEMS))
	return optionalGap(random) + parts.map((part) => part + gap(random)).join('')
}

// Statements that are broken inside the import itself. Both implementations must reject them.
const BROKEN_IMPORTS = [
	'import "./a.sol"',
	'import "";',
	'import ./a.sol;',
	'import {} from "./a.sol";',
	'import {A,} from "./a.sol";',
	'import {A B} from "./a.sol";',
	'import {A} "./a.sol";',
	'import * from "./a.sol";',
	'import * as X "./a.sol";',
	'import "./a.sol" as;',
	'import "./a.sol" "./b.sol";',
	'import "./\\q.sol";',
	'import "./\\x4.sol";',
	'import "./\\xff.sol";',
	'import "./\\ud83d.sol";',
	'import "./é.sol";',
	'import "./a\n.sol";',
	'import "./a.sol',
	'import hex"41";',
	'import {1a} from "./a.sol";',
	'contract C { import "./a.sol"; }',
	'uint constant x = import "./a.sol";',
	'import "./a\\x00.sol";',
	'/* import "./a.sol"; import',
]

const FILE_NAMES = [
	'A.sol',
	'B.sol',
	'deep/C.sol',
	'deep/er/D.sol',
	"it's.sol",
	'with space.sol',
	'é.sol',
	'q"uote.sol',
]

/**
 * Writes a random project: relative imports with cycles, two remappings where one prefix extends the
 * other, a lib directory, a package reached through a symlink, and indirect spellings of one path.
 */
const project = (random, root) => {
	const write = (name, text) => {
		const file = path.join(root, name)
		fs.mkdirSync(path.dirname(file), { recursive: true })
		fs.writeFileSync(file, text)
	}
	const relative = (from, to) => {
		const plain = path.posix.relative(path.posix.dirname(from), to)
		const dotted = plain.startsWith('.') ? plain : `./${plain}`
		return random.chance(0.2) ? dotted.replace('/', random.pick(['//', '/./', '/x/../'])) : dotted
	}
	const local = FILE_NAMES.filter(() => random.chance(0.7)).map((name) => `src/${name}`)
	const outside = [
		['@pkg/One.sol', 'vendor/pkg/One.sol'],
		['@pkg/sub/Two.sol', 'vendor/special/Two.sol'],
		['@pkg/x/../One.sol', undefined],
		['inlib/Three.sol', 'lib/inlib/Three.sol'],
		['linked/Four.sol', 'store/linked/Four.sol'],
	]
	for (const name of local) {
		const imports = [...local, 'src/Entry.sol'].filter(() => random.chance(0.35)).map((to) => relative(name, to))
		for (const [specifier] of outside) if (random.chance(0.2)) imports.push(specifier)
		if (random.chance(0.2)) imports.push(relative(name, 'vendor/pkg/One.sol'))
		write(name, source(random, imports))
	}
	for (const [, file] of outside) if (file) write(file, source(random, []))
	fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
	fs.symlinkSync('../store/linked', path.join(root, 'node_modules/linked'))
	// Different spellings of one file are one module.
	const entry = `${root}/src${random.pick(['/', '/', '//', '/./'])}Entry.sol`
	const imports = local.filter(() => random.chance(0.6)).map((to) => relative('src/Entry.sol', to))
	for (const [specifier] of outside) if (random.chance(0.4)) imports.push(specifier)
	const code = source(random, imports)
	fs.writeFileSync(entry, code)
	const remappings = [
		['@pkg/', `${root}/vendor${random.pick(['/', '/./', '//'])}pkg`],
		['@pkg/sub/', path.join(root, 'vendor/special/')],
	]
	if (random.chance(0.5)) remappings.reverse()
	return { entry, code, remappings, libs: [path.join(root, 'lib')] }
}

module.exports = { BROKEN_IMPORTS, createRandom, project, source }
