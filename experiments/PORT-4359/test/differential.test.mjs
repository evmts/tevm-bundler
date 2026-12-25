// Compares the portable package with the original Rust addon on the same input.
//
//   ORIGINAL_ADDON=/path/to/tevm_resolutions_rs.<platform>.node \
//   SOLIDITY_MODULES=/path/to/node_modules node --test test/differential.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { buildPackages } from '../build.mjs'
import { entryFor, remappings, solidityFiles } from '../corpus.mjs'

const require = createRequire(import.meta.url)
const { ORIGINAL_ADDON, SOLIDITY_MODULES } = process.env
const skip = !ORIGINAL_ADDON && 'set ORIGINAL_ADDON to a built tevm_resolutions_rs .node file'
const skipCorpus = skip || (!SOLIDITY_MODULES && 'set SOLIDITY_MODULES to a node_modules directory')

const scratch = mkdtempSync(join(tmpdir(), 'port-4359-'))
const [packageDirectory] = buildPackages(join(scratch, 'dist'))
const candidate = require(packageDirectory)
const original = skip ? undefined : require(ORIGINAL_ADDON)

const settle = (promise) =>
	promise.then(
		(value) => ({ value }),
		(error) => ({ error }),
	)

/** A parse error outranks the path errors that the addon lists next to it. */
const kindOf = ({ message }) =>
	['ParseError', 'PathResolutionError', 'ReadError'].find((kind) => message.includes(kind))

/**
 * Runs both implementations. Whatever the original accepts, the candidate must
 * return unchanged. The candidate may accept more, because it leaves contract
 * bodies to the compiler, so it may miss a parse error but never invent one.
 */
const compare = async (name, ...args) => {
	const [before, after] = await Promise.all([settle(original[name](...args)), settle(candidate[name](...args))])
	if (before.value) {
		assert.ifError(after.error)
		assert.deepEqual(after.value, before.value)
		return 'equal'
	}
	const expected = kindOf(before.error)
	if (after.value) {
		assert.equal(expected, 'ParseError')
		return 'accepted'
	}
	const actual = kindOf(after.error)
	assert.equal(after.error.code, before.error.code)
	if (actual === 'ParseError') assert.equal(expected, 'ParseError')
	return actual === expected ? 'rejected' : 'rejected for another reason'
}

const tally = async (runs) => {
	const counts = {}
	for (const run of runs) {
		const outcome = await run()
		counts[outcome] = (counts[outcome] ?? 0) + 1
	}
	return counts
}

/** A small deterministic generator, so a failure can be replayed from its seed. */
const random = (seed) => {
	let state = seed
	return (limit) => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 2 ** 32) * limit)
	}
}

test('every published contract resolves to the same imports', { skip: skipCorpus }, async (t) => {
	const files = solidityFiles(SOLIDITY_MODULES)
	assert.ok(files.length > 1000, `only ${files.length} files`)
	const maps = remappings(SOLIDITY_MODULES)
	const counts = await tally(
		files.map((file) => () => compare('resolveImportsJs', file, readFileSync(file, 'utf8'), maps, [])),
	)
	t.diagnostic(JSON.stringify({ files: files.length, ...counts }))
	assert.ok(counts.equal > files.length * 0.95)
})

test('whole module graphs are equal', { skip: skipCorpus }, async (t) => {
	const maps = remappings(SOLIDITY_MODULES)
	const equal = []
	for (const [prefix] of maps) {
		const name = prefix.slice(0, -1)
		const { file, code } = entryFor(SOLIDITY_MODULES, name)
		const outcome = await compare('moduleFactoryJs', file, code, maps, [])
		if (outcome === 'equal') equal.push(name)
		t.diagnostic(`${name}: ${outcome}`)
	}
	// The other packages import dependencies that their npm archives do not contain.
	assert.deepEqual(equal, [
		'@openzeppelin/contracts',
		'@openzeppelin/contracts-upgradeable',
		'@uniswap/v3-core',
		'solady',
		'solmate',
	])
})

test('mutated contracts never lose an accepted result', { skip: skipCorpus }, async (t) => {
	const next = random(4359)
	const maps = remappings(SOLIDITY_MODULES)
	const files = solidityFiles(SOLIDITY_MODULES).filter((file) => readFileSync(file).length < 20000)
	const tokens = ['"', "'", '/*', '*/', '//', '\\', '{', '}', ';', '\n', '\r\n', 'import ', 'é', '\u00a0', '\0', '"\\"']
	const runs = Array.from({ length: 6000 }, () => () => {
		const file = files[next(files.length)]
		let code = readFileSync(file, 'utf8')
		for (let edits = 1 + next(3); edits > 0; edits--) {
			// Most edits land in the first lines, where the imports are.
			const at = next(next(2) ? Math.min(code.length, 900) : code.length)
			const cut = next(3) ? 0 : next(12)
			code = code.slice(0, at) + (next(4) ? tokens[next(tokens.length)] : '') + code.slice(at + cut)
		}
		return compare('resolveImportsJs', file, code, maps, []).catch((cause) => {
			throw new Error(`${file}\n${code}`, { cause })
		})
	})
	const counts = await tally(runs)
	t.diagnostic(JSON.stringify(counts))
	assert.ok(counts.equal > 500 && counts.rejected > 500, 'the mutations must exercise both outcomes')
})

test('generated import directives agree', { skip }, async (t) => {
	const next = random(20261225)
	const pick = (...options) => options[next(options.length)]
	const gap = () => pick(' ', '\n', '\r\n', '\t', ' /* " ; */ ', ' // x\n', ' /**/ ', ' /***/ ')
	const maybe = () => (next(3) ? '' : gap())
	const segment = () =>
		pick('a', 'B', '..', '.', '', 'x y', '\\x41', '\\u00e9', "\\'", '\\"', '\\\\', '\\\n', '\\\r\n', '\\n', '$&', '\\q')
	const literal = () => {
		const quote = pick('"', "'")
		const path = pick('./', '../', '@p/', '@p/v2/', '/', '') + Array.from({ length: 1 + next(4) }, segment).join('/')
		return quote + path + quote
	}
	const directive = () => {
		const name = () => pick('A', 'from', '_x', '$y', 'error', 'B9')
		const item = () => name() + (next(2) ? `${gap()}as${gap()}${name()}` : '')
		const items = Array.from({ length: 1 + next(3) }, item).join(`${maybe()},${maybe()}`)
		const end = next(25) ? `${maybe()};` : ''
		return pick(
			() => `import${maybe()}${literal()}${end}`,
			() => `import${gap()}${literal()}${gap()}as${gap()}${name()}${end}`,
			() => `import${maybe()}*${maybe()}as${gap()}${name()}${gap()}from${maybe()}${literal()}${end}`,
			() => `import${maybe()}{${maybe()}${items}${maybe()}}${maybe()}from${maybe()}${literal()}${end}`,
			() => `/* import "./no"; */ contract C${next(99)} { string s = "import './no';"; }`,
			() => '// import "./no";\n',
			() => 'pragma solidity >=0.8.0 <0.9.0;',
		)()
	}
	const maps = [
		['@p/', join(scratch, 'one')],
		['@p/v2/', `${join(scratch, 'two')}/`],
		['@p/', '/ignored'],
	]
	const runs = Array.from({ length: 20000 }, () => () => {
		const code = Array.from({ length: 1 + next(4) }, directive).join(maybe())
		return compare('resolveImportsJs', join(scratch, 'src/Main.sol'), code, maps, [])
	})
	const counts = await tally(runs)
	t.diagnostic(JSON.stringify(counts))
	assert.ok(counts.equal > 2000 && counts.rejected > 2000, 'the generator must exercise both outcomes')
})

test('remapping, symlink, library and package rules agree', { skip }, async () => {
	const root = join(scratch, 'paths')
	const put = (file, code = '') => {
		mkdirSync(dirname(join(root, file)), { recursive: true })
		writeFileSync(join(root, file), code)
	}
	for (const file of [
		'lib/pkg/A.sol',
		'lib/pkg/v2/B.sol',
		'custom/B.sol',
		'outside/S.sol',
		'src/é.sol',
		'src/q\'"\\.sol',
	])
		put(file, `contract C {} // ${file}`)
	put('src/tab\tline\ndel\x7f.sol')
	put('node_modules/dep/D.sol')
	put('node_modules/main/package.json', '{"main":"./sub/M.sol"}')
	put('node_modules/main/sub/M.sol')
	put('node_modules/broken/package.json', '{')
	put('node_modules/broken/index.json')
	put('src/node_modules/near/N.sol')
	put('vendor/node_modules/deep/E.sol')
	put('vendor/flat/F.sol')
	symlinkSync(join(root, 'outside'), join(root, 'lib/pkg/link'))
	symlinkSync(join(root, 'gone'), join(root, 'lib/pkg/dangling'))
	symlinkSync(join(root, 'node_modules/dep'), join(root, 'node_modules/alias'))
	const main = join(root, 'src/Main.sol')
	const maps = [
		['pkg/', join(root, 'lib/pkg')],
		['pkg/v2/', `${root}/custom/`],
		['pkg/v2/', '/ignored'],
		['none/', join(root, 'absent')],
		['./', '/never'],
		['up/', `${root}/src/../lib/pkg`],
	]
	const paths = [
		...[
			'./é.sol',
			'./tab\\tline\\ndel\\x7f.sol',
			'./\\u00e9.sol',
			'./q\\\'\\"\\\\.sol',
			'../lib/pkg/A.sol',
			'./missing.sol',
			'../../../../../../../../x.sol',
		],
		...[
			'pkg/A.sol',
			'pkg/v2/B.sol',
			'pkg/v2/../v2/B.sol',
			'pkg/../outside/S.sol',
			'pkg/x/../A.sol',
			'pkg//A.sol',
			'pkg/',
		],
		...['pkg/link/S.sol', 'pkg/link/none.sol', 'pkg/dangling', 'pkg/dangling/x.sol', 'pkg/none/x.sol', 'none/x.sol'],
		...['pkg/\\\\A.sol', 'up/A.sol', 'dep/D.sol', 'alias/D.sol', 'main', 'broken', 'near/N.sol', 'deep/E.sol'],
		...['flat/F.sol', 'src/Main.sol', `${root}/custom/B.sol`, '/nowhere.sol', 'dep', 'nope/x.sol', '.', '..', 'fs'],
	]
	for (const path of paths) {
		const code = `import "${path}"; contract Main {}`
		for (const libs of [[], [join(root, 'vendor'), root], null]) {
			for (const file of [main, join(root, 'src'), join(root, 'src//./Main.sol')]) {
				await compare('resolveImportsJs', file, code, maps, libs)
				await compare('moduleFactoryJs', file, code, maps, libs)
			}
		}
	}
	const all = paths.slice(0, 5).map((path) => `import '${path}';`)
	await compare('resolveImportsJs', main, all.join(''), maps, [])
})

test('cycles, empty files, CRLF, UTF-8 and unreadable sources agree', { skip }, async () => {
	const root = join(scratch, 'files')
	mkdirSync(root)
	const files = {
		'Main.sol': 'import "./A.sol"; import "./Main.sol"; import "./Empty.sol"; import "./Text.sol";\r\n',
		'A.sol': "import './Main.sol'; import './A.sol';",
		'Empty.sol': '',
		'Text.sol': '// 漢字 😀\r\nimport "./A.sol"; contract T { string s = unicode"é"; }\r\n',
		'Latin1.sol': Buffer.from('// \xe9', 'latin1'),
		'Bom.sol': '\ufeffcontract B {}',
	}
	for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content)
	const run = (code) => compare('moduleFactoryJs', join(root, 'Main.sol'), code, [], [])
	assert.equal(await run(files['Main.sol']), 'equal')
	assert.equal(await run('import "./Latin1.sol";'), 'rejected')
	assert.equal(await run('import "./Bom.sol";'), 'rejected')
	assert.equal(await run('import "./Absent.sol";'), 'rejected')
	assert.equal(await run('// lone surrogate \ud800\nimport "./A.sol";'), 'equal')
	assert.equal(await run(`${'x'.repeat(65536 * 3)}; import "./A.sol";`), 'accepted')
	assert.equal(await run(`/*${'*'.repeat(65536 * 3)}/ import "./A.sol";`), 'equal')
})
