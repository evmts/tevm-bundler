'use strict'
// Seeded differential fuzz of today's binding against the candidate on generated projects with
// odd spellings, escapes, remappings, libraries, symbolic links, cycles and damaged sources.
// Usage: node fuzz.cjs <today.node> <candidate dir> <empty work dir> [projects] [seed]
//
// Whenever today's binding returns a result, the candidate must return the same one. The
// candidate may accept a file with a syntax error that does not affect its imports (`recovered`).
// It must not accept anything that today's binding refuses to resolve or read (`laxer`).
//
// Today's binding loads files concurrently, and when a project spells one path in two ways its
// answer depends on which load ends first. A mismatch counts as `unstable` instead of `different`
// only if today's binding itself also gives the candidate's exact answer when asked again.

const { mkdirSync, symlinkSync, writeFileSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { isDeepStrictEqual } = require('node:util')

const [todayPath, candidatePath, work, projects = '300', seedText = '4364'] = process.argv.slice(2)
const today = require(resolve(todayPath))
const candidate = require(resolve(candidatePath))

let state = Number(seedText) >>> 0
let tidy = false
const random = () => {
	state = (state + 0x6d2b79f5) >>> 0
	let t = Math.imul(state ^ (state >>> 15), 1 | state)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return (t ^ (t >>> 14)) >>> 0
}
const below = (n) => random() % n
const pick = (list) => list[below(list.length)]
const chance = (percent) => below(100) < percent

const DIRS = [
	'src',
	'src/a',
	'src/a/b',
	'lib',
	'lib/x',
	'node_modules/pkg',
	'node_modules/@s/pkg/c',
	'src/a/node_modules/near',
	'lib/node_modules/inlib',
	'out',
]
const NAMES = [
	'A.sol',
	'B.sol',
	'C-d.sol',
	'E_$.sol',
	'F f.sol',
	"G'g.sol",
	'H"h.sol',
	'I\\i.sol',
	'É.sol',
	'noext',
	'K.txt',
]
const TRIVIA = [
	' ',
	'\n',
	'\t',
	'\r\n',
	' /* import "no.sol"; */ ',
	' // import "no.sol";\n',
	'/**/',
	' /* ** / * */ ',
	' // é "\n',
	' ////\r',
]
const FILLER = [
	'contract C { function f() public pure returns (uint) { return 6 / 2; } }',
	'library L { string constant S = "import \\"no.sol\\";"; }',
	"string constant T = 'it\\'s { // not a comment';",
	'contract D { function g() public { assembly { let import := 1 if import { import := 2 } } } }',
	'interface importer { event imported(uint importing); }',
	'uint constant my_import = 1;',
	'contract E { /* } */ // {\n }',
	'string constant U = unicode"é { \\u00e9";',
	'bytes constant H = hex"00ff";',
	'string constant V = "a\\\nb";',
	'struct import_ { uint a; }',
	'/// @dev import "no.sol";\ncontract F {}',
	'pragma solidity ^0.8.0;',
	'pragma experimental "x";',
	'pragma odd } import "no.sol" as { /* ; */ ";";',
]

const encode = (path, quote) => {
	let out = ''
	for (const c of path) {
		const code = c.codePointAt(0)
		if (c === quote || c === '\\') out += `\\${c}`
		else if (code > 0x7e)
			out += chance(50)
				? [...Buffer.from(c)].map((b) => `\\x${b.toString(16).padStart(2, '0')}`).join('')
				: `\\u${code.toString(16).padStart(4, '0')}`
		else if (chance(3)) out += `\\x${code.toString(16).padStart(2, '0')}`
		else if (chance(1)) out += `\\\n${c}`
		else out += c
	}
	return out
}

const spell = (path) =>
	path
		.split('/')
		.map((part, i) => (i > 0 && chance(4) ? pick([`./${part}`, `/${part}`, `x/../${part}`]) : part))
		.join('/')

const importLine = () => {
	const name = pick(tidy ? NAMES.slice(0, 9) : NAMES)
	const path = spell(
		pick([
			...(tidy ? Array(24).fill(() => pick([`./${name}`, `./${name}`, `@s/pkg/c/${name}`])) : []),
			() => `./${name}`,
			() => `../${name}`,
			() => `./a/${name}`,
			() => `../../${name}`,
			() => `./link/${name}`,
			() => `pkg/${name}`,
			() => `@s/pkg/c/${name}`,
			() => `near/${name}`,
			() => `inlib/${name}`,
			() => `x/${name}`,
			() => `m/${name}`,
			() => `m/sub/${name}`,
			() => `m/../${name}`,
			() => `m/link/${name}`,
			() => `miss/${name}`,
			() => name,
			() => `./${name}/`,
		])(),
	)
	const quote = pick(['"', "'"])
	const literal = `${quote}${encode(path, quote)}${quote}`
	const t = () => pick(TRIVIA)
	return pick([
		() => `import${t()}${literal}${chance(20) ? t() : ''};`,
		() => `import${literal}${t()}as${t()}X${t()};`,
		() => `import${t()}*${t()}as${t()}Y${t()}from${t()}${literal};`,
		() => `import${t()}{${t()}P${t()}as${t()}Q${t()},R}${t()}from${literal};`,
		() => `import{S}from${literal};`,
	])()
}

const source = () => {
	const parts = Array.from({ length: below(7) }, () => (chance(tidy ? 25 : 60) ? importLine() : pick(FILLER)))
	let text = parts.map((part) => part + pick(TRIVIA)).join('')
	if (chance(tidy ? 1 : 12) && text.length > 0) {
		const at = below(text.length)
		text = pick([
			() => text.slice(0, at),
			() => text.slice(0, at) + text.slice(at + 1 + below(4)),
			() =>
				text.slice(0, at) +
				pick(['"', "'", '{', '}', '/*', '*/', '//', '\\', ';', 'import', 'é', '\0', '/']) +
				text.slice(at),
		])()
	}
	return text
}

const attempt = async (f) => {
	try {
		return { ok: { ...(await f()) } }
	} catch (error) {
		return { error: error.message }
	}
}

const alsoAnswers = async (ask, expected) => {
	for (let i = 0; i < 64; i++) {
		if (isDeepStrictEqual((await attempt(ask)).ok, expected)) return true
	}
	return false
}

const main = async () => {
	let failures = 0
	const tally = {
		cases: 0,
		same: 0,
		sameFailure: 0,
		unstable: 0,
		recovered: 0,
		laxer: 0,
		lost: 0,
		different: 0,
		largest: 0,
	}
	for (let project = 0; project < Number(projects); project++) {
		const root = join(resolve(work), `p${project}`)
		const files = []
		// Tidy projects have every file, so that long import chains resolve.
		tidy = project % 2 === 0
		for (const dir of DIRS) {
			mkdirSync(join(root, dir), { recursive: true })
			for (const name of NAMES) {
				if (!chance(tidy ? 100 : 60)) continue
				const path = join(root, dir, name)
				const text = source()
				writeFileSync(path, text)
				files.push([path, text])
			}
		}
		for (const [target, at] of [
			['../out', 'lib/link'],
			['a', 'src/link'],
			['../src/a', 'lib/inner'],
			['nowhere', 'lib/x/link'],
		]) {
			if (chance(70)) symlinkSync(target, join(root, at))
		}
		const remappings = [
			['m/', 'lib'],
			['m/sub/', 'lib/x/'],
			['m/', 'out'],
			['miss/', 'gone'],
			['./', 'out'],
			['pkg/', 'src/a/../a'],
		]
			.filter(() => chance(60))
			.map(([prefix, target]) => [prefix, join(root, target) + (target.endsWith('/') ? '/' : '')])
		const libs = ['lib', 'gone', 'lib/x'].filter(() => chance(50)).map((lib) => join(root, lib))
		for (const [path, text] of files) {
			const entry = chance(5)
				? join(dirname(path), 'NotOnDisk.sol')
				: chance(5)
					? path.replace('/src/', '//src/./')
					: path
			for (const name of ['resolveImportsJs', 'moduleFactoryJs']) {
				const [askToday, askCandidate] = [today, candidate].map((api) => () => api[name](entry, text, remappings, libs))
				const [a, b] = await Promise.all([attempt(askToday), attempt(askCandidate)])
				tally.cases++
				let verdict = a.ok ? 'same' : 'sameFailure'
				if (a.ok && b.ok) {
					if (isDeepStrictEqual(b.ok, a.ok)) tally.largest = Math.max(tally.largest, Object.keys(a.ok).length)
					else verdict = (await alsoAnswers(askToday, b.ok)) ? 'unstable' : 'different'
				} else if (a.ok) verdict = 'lost'
				else if (b.ok) verdict = /ParseError/.test(a.error) ? 'recovered' : 'laxer'
				tally[verdict]++
				if (['laxer', 'lost', 'different'].includes(verdict)) {
					if (++failures <= 3)
						console.log(
							verdict,
							name,
							entry,
							{ remappings, libs },
							a.error ?? b.error ?? { today: a.ok, candidate: b.ok },
						)
				}
			}
		}
	}
	console.log(JSON.stringify({ seed: Number(seedText), projects: Number(projects), ...tally }))
	process.exitCode = failures > 0 ? 1 : 0
}

main()
