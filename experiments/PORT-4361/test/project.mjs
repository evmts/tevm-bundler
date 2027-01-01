// Random Solidity-like projects that aim at the lexer, the resolver and the file system together.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const NAMES = ['A.sol', 'B.sol', 'C.sol', 'D.sol', 'é.sol', '𝒳 y.sol', "q'uote.sol", 'dq".sol', 'E.sol']
const DIRECTORIES = [
	'src',
	'src/deep',
	'lib/p',
	'lib/p/x',
	'lib/px',
	'node_modules/p',
	'node_modules/@s/p',
	'src/node_modules/p',
	'src/deep/node_modules/p',
	'alt',
]
const PRAGMA = [
	...Array(12).fill('pragma solidity ^0.8.20;\n'),
	'pragma solidity >=0.4.22 <0.9.0;\n',
	'pragma  solidity\t0.8.1 ;\n',
	'pragma solidity >= 0.8.0;\n',
	'pragma solidity\u00a0^0.8.0;\n',
	'pragma solidity ^0.8;\n',
	'pragma solidity ^0.7.0 || ^0.8.0;\n',
	'// pragma solidity 0.8.0;\n',
	'',
]

export const allFiles = DIRECTORIES.flatMap((directory) => NAMES.map((name) => `${directory}/${name}`))

// `random.wild` is the share of unusual input. Mostly tame projects give deep graphs, wild ones give errors.
const specifier = (random, from) => {
	const target = random.pick(allFiles)
	const relative = path.posix.relative(path.posix.dirname(from), target)
	const name = random.pick(NAMES)
	if (!random.chance(random.wild)) {
		const local = relative.startsWith('.') ? relative : `./${relative}`
		return random.pick([local, local, local, `p/${name}`, `@m/${name}`, `@m/x/${name}`])
	}
	return random.pick([
		...Array(8).fill(relative.startsWith('.') ? relative : `./${relative}`),
		...Array(4).fill(`p/${name}`),
		`@s/p/${name}`,
		`p/../p/${name}`,
		`p//${name}`,
		`@m/${name}`,
		`@m/x/${name}`,
		`@m/../${name}`,
		`@m/../px/${name}`,
		`@mx${name}`,
		`././/${name}`,
		`.hidden/${name}`,
		`../../../../../${name}`,
		'p',
		'fs',
		`/${target}`,
		`.\\${name}`,
		'',
	])
}

const escaped = (random, text) => {
	if (!random.chance(random.wild / 5) || text === '') return text
	const at = random.below(text.length)
	const hex = text.charCodeAt(at).toString(16)
	const swap = random.pick([
		`\\x${hex.padStart(2, '0')}`,
		`\\u${hex.padStart(4, '0')}`,
		`\\\n${text[at]}`,
		`\\\r\n${text[at]}`,
		'\\q',
	])
	return text.slice(0, at) + swap + text.slice(at + 1)
}

const statement = (random, from) => {
	const importPath = specifier(random, from)
	const fitting = importPath.includes("'") ? '"' : importPath.includes('"') ? "'" : random.pick(['"', '"', "'"])
	const quote = random.chance(random.wild / 5) ? '"' : fitting
	const text = `${quote}${escaped(random, importPath)}${random.chance(random.wild / 40) ? '' : quote}`
	return random.pick([
		...Array(6).fill(`import ${text};\n`),
		`import {A, B as C} from ${text};\r\n`,
		`import * as X from ${text};`,
		`import ${text} as Y;\n`,
		`import/* "no.sol"; */${text};\n`,
		`import // 'no.sol'\n ${text};\n`,
		`import\n{A}\nfrom\n${text}\n`,
		`// import ${text};\n`,
		`//\rimport ${text};`,
		`/* import ${text}; */`,
		`/*/ import ${text}; /*/`,
		`string s = "import ./no.sol \\" ${quote === '"' ? "'" : '"'}; import";\n`,
		`$import ${text};\n`,
		`ximport ${text};\n`,
		`éimport ${text};\n`,
		`import;${text}\n`,
	])
}

const NOISE = [
	'contract K {}\n',
	'important imports import_ ',
	"'\\'' ",
	'"\\\\" ',
	'/** NatSpec: import "./A.sol"; */\n',
	'"unterminated\n',
	"'\\\r\n still open'",
	'/',
	'*/',
	'\ufeff',
	'\ufffd',
	'\ud800',
	'𝒳',
	'\u2028',
	' \t\n',
	'pragma abicoder v2;\n',
]

export const randomSource = (random, from) => {
	let text = random.chance(random.wild / 3) ? random.pick(PRAGMA) : PRAGMA[0]
	for (let n = random.below(7); n > 0; n--) text += random.chance(0.75) ? statement(random, from) : random.pick(NOISE)
	if (random.chance(random.wild / 40)) text += '/* open import "./A.sol";'
	return text
}

const encode = (random, text) =>
	random.chance(random.wild / 40)
		? Buffer.concat([Buffer.from(text), Buffer.from([random.pick([0xff, 0xc0, 0xe2, 0xed]), 0xa0])])
		: text

export const writeSource = (random, root, file) => {
	const target = path.join(root, file)
	mkdirSync(path.dirname(target), { recursive: true })
	writeFileSync(target, encode(random, randomSource(random, file)))
}

/** Writes a project and returns a configuration under which its tame imports resolve. */
export const createProject = (random, root) => {
	for (const name of ['src', 'lib', 'node_modules', 'alt'])
		rmSync(path.join(root, name), { recursive: true, force: true })
	random.wild = random.pick([0, 0.005, 0.02, 0.5])
	const density = random.pick([0.9, 1, 1, 1])
	for (const file of allFiles) if (random.chance(density)) writeSource(random, root, file)
	return {
		remappings: { '@m/': `${root}/lib/p/`, '@m/x/': `${root}/alt/`, '@m': `${root}/lib/p` },
		libs: [`${root}/lib`],
	}
}

export const randomConfig = (random, root) => {
	const remappings = {}
	const keys = ['@m/', '@m/x/', '@m', './', 'p/', '']
	const values = [`${root}/lib/p/`, `${root}/lib/p`, 'lib/p/', './alt/', `${root}/alt/../src/`, 'src\\deep\\', '/', '']
	for (const key of keys)
		if (random.chance(key === '' || key === './' ? 0.03 : 0.3)) remappings[key] = random.pick(values)
	const libs = [`${root}/lib`, `${root}/alt/`, 'lib', `${root}/none`].filter(() => random.chance(0.2))
	return { remappings, libs }
}
