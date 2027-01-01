'use strict'
/**
 * Correctness suite. It needs only Node, so it also runs on a 32-bit ARM device:
 *
 *   node test.cjs                      engine against the graph that is correct by construction
 *   node test.cjs --native <dir>       also against the original addon (a directory holding its index.js)
 *
 * The harness is local because `node:test` is missing from the old Node lines that serve 32-bit ARM.
 */
const assert = require('assert')
const fs = require('fs')
const Module = require('module')
const os = require('os')
const path = require('path')
const { createProject, canonical, random } = require('./project.cjs')

const at = process.argv.indexOf('--native')
const native = at === -1 ? undefined : require(path.resolve(process.argv[at + 1]))
const enginePath = path.join(__dirname, 'index.cjs')
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4360-')))
let directories = 0
const freshRoot = () => {
	const root = path.join(base, `t${directories++}`)
	fs.mkdirSync(root)
	return root
}
const write = (root, files) => {
	for (const name of Object.keys(files)) {
		fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
		fs.writeFileSync(path.join(root, name), files[name])
	}
}
/** Backdates a file, so its stamp is old enough to be trusted. The change time cannot be set, so tests wait for it. */
const pause = (ms) => new Promise((resume) => setTimeout(resume, ms))
const codeOf = (run) => {
	try {
		run()
	} catch (error) {
		return error.code
	}
	return 'no error'
}

const tests = []
const test = (name, run) => tests.push({ name, run })

/** Compares one engine with the oracle on seeded projects. The negative controls below reuse it. */
const checkProjects = (engine, seeds, only = {}) => {
	for (const seed of seeds) {
		const project = createProject(Object.assign({ root: freshRoot(), seed, modules: 1 + (seed % 23) }, only))
		const graph = engine.moduleFactorySync(project.entry, project.code, project.remappings, project.libs)
		assert.strictEqual(canonical(graph), canonical(project.expected), `seed ${seed}`)
	}
}
const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i)

const engine = require('./index.cjs')

test('graphs equal the graph that is correct by construction', () => {
	checkProjects(engine, range(1, 121))
	checkProjects(engine, [7], { modules: 400, fanout: 5, adverse: false })
})

test('sync, async and warm results are the same bytes', async () => {
	for (const seed of range(200, 220)) {
		const { entry, code, remappings, libs, expected } = createProject({ root: freshRoot(), seed, modules: 24 })
		const session = new engine.Session({ remappings, libs })
		const results = [
			await engine.moduleFactoryJs(entry, code, remappings, libs),
			session.moduleFactory(entry, code),
			session.moduleFactory(entry, code),
			await session.moduleFactoryAsync(entry, code),
		]
		for (const graph of results) assert.strictEqual(canonical(graph), canonical(expected))
	}
})

test('a slow disk switches to read-ahead without changing the result', async () => {
	const { entry, code, remappings, libs, expected } = createProject({ root: freshRoot(), seed: 5, modules: 60 })
	const real = { readFileSync: fs.readFileSync }
	let syncReads = 0
	fs.readFileSync = (file, ...rest) => {
		if (String(file).endsWith('.sol')) {
			syncReads++
			for (const end = Date.now() + 3; Date.now() < end; );
		}
		return real.readFileSync(file, ...rest)
	}
	try {
		assert.strictEqual(canonical(await engine.moduleFactoryJs(entry, code, remappings, libs)), canonical(expected))
	} finally {
		fs.readFileSync = real.readFileSync
	}
	const modules = Object.keys(expected).length
	assert.ok(syncReads > 0 && syncReads < modules / 2, `${syncReads} synchronous reads for ${modules} modules`)
})

test('import syntax', () => {
	const paths = (code) => engine.scanImports(code, 'x.sol').map(({ specifier }) => specifier)
	const cases = [
		['import "a";', ['a']],
		["import 'a' as x;import {b as c, d} from 'e';import * as f from \"g\";", ['a', 'e', 'g']],
		['import {from} from "a"; import "b" as from;', ['a', 'b']],
		['import/*;*/"a"// "b"\n;', ['a']],
		['// import "a";\n/* import "b"; */ contract C { string s = \'import "c";\'; }', []],
		['contract C {} // it\'s important\nimport "late";', ['late']],
		['contract important { uint $import; uint import_; uint _import; }', []],
		['string constant s = "\\\\"; import "a";', ['a']],
		['string constant s = "\\"; import \\"a\\";";', []],
		['import "\\x61\\u0062\\\n\\\r\nc\\\\\\"\\\'";', ['abc\\"\'']],
		['import "\\xe6\\x96\\x87\\xf0\\x9f\\x93\\xa6";', ['\u6587\ud83d\udce6']],
		['/* open import "a";', []],
		['', []],
		[`string constant s = "${'a\\n'.repeat(1 << 20)}"; /*${'* '.repeat(1 << 20)}*/ import "a";`, ['a']],
		[`import "${'a\\\n'.repeat(1 << 16)}";`, ['a'.repeat(1 << 16)]],
	]
	for (const [code, expected] of cases) assert.deepStrictEqual(paths(code), expected, code.slice(0, 80))
	const bad = {
		BAD_IMPORT: [
			'import;',
			'import "a"',
			'import a from "a";',
			'import {} from "a";',
			'import {a,} from "a";',
			'import "a" "b";',
			'import // "a";\n5',
			'import /* a */ 5 /* b */ "c";',
		],
		BAD_ESCAPE: ['import "\\a";', 'import "\\x6";', 'import "\\u00e";', 'import "\\xff";', 'import "\\ud83d";'],
	}
	for (const code of Object.keys(bad)) {
		for (const text of bad[code])
			assert.strictEqual(
				codeOf(() => paths(text)),
				code,
				text,
			)
	}
})

test('remappings stay inside their target', () => {
	const root = freshRoot()
	write(root, { 'lib/real/A.sol': '', 'lib/v2/B.sol': '', 'sibling/A.sol': '', 'src/A.sol': '', 'first/A.sol': '' })
	fs.symlinkSync('../sibling', `${root}/lib/outside`)
	fs.symlinkSync('real', `${root}/lib/inside`)
	fs.symlinkSync('missing', `${root}/lib/dangling`)
	const resolve = (specifier, remappings) => {
		const imports = engine.resolveImportsSync(`${root}/src/Main.sol`, `import "${specifier}";`, remappings, [])
		return path.posix.relative(root, imports[0].absolute)
	}
	const pkg = [['pkg/', `${root}/lib`]]
	assert.strictEqual(resolve('pkg/inside/A.sol', pkg), 'lib/inside/A.sol')
	assert.strictEqual(resolve('pkg/inside/new.sol', pkg), 'lib/inside/new.sol')
	assert.strictEqual(resolve('pkg/x/../real/A.sol', pkg), 'lib/real/A.sol')
	for (const specifier of [
		'pkg/../src/A.sol',
		'pkg/outside/A.sol',
		'pkg/outside/new.sol',
		'pkg/a/../../lib/v2/B.sol',
	]) {
		assert.strictEqual(
			codeOf(() => resolve(specifier, pkg)),
			'ESCAPES_TARGET',
			specifier,
		)
	}
	assert.strictEqual(
		codeOf(() => resolve('pkg/dangling', pkg)),
		'BAD_PATH',
	)
	assert.strictEqual(
		codeOf(() => resolve('pkg/a\\0', pkg)),
		'BAD_ESCAPE',
	)
	assert.strictEqual(
		codeOf(() => resolve('pkg/a\\x00', pkg)),
		'BAD_PATH',
	)
	const ordered = [
		['pkg/', `${root}/lib`],
		['pkg/v2/', `${root}/first`],
		['pkg/v2/', `${root}/sibling`],
		['./', `${root}/lib`],
	]
	assert.strictEqual(resolve('pkg/v2/A.sol', ordered), 'first/A.sol', 'longest prefix, then the first of equal ones')
	assert.strictEqual(resolve('./A.sol', ordered), 'src/A.sol', 'relative imports ignore remappings')
	assert.throws(() => resolve('pkg/A.sol', [['pkg/', '']]), TypeError)
})

test('a session re-reads exactly what changed', async () => {
	const root = freshRoot()
	const main = `${root}/src/Main.sol`
	const code = 'import "./A.sol"; import "pkg/P.sol";'
	write(root, {
		'src/Main.sol': code,
		'src/A.sol': 'import "./B.sol"; contract A {}',
		'src/B.sol': 'contract B {} // 1',
		'src/C.sol': 'contract C {}',
		'node_modules/pkg/P.sol': 'contract P {}',
	})
	const session = new engine.Session()
	const run = (text = code) => session.moduleFactory(main, text)
	const cold = run()
	assert.deepStrictEqual(session.counters, { read: 3, scanned: 4, modules: 4 })

	run()
	assert.strictEqual(session.counters.read, 3, 'files written moments ago are not trusted yet')
	assert.strictEqual(session.counters.scanned, 0)
	await pause(2100)
	run()
	run()
	assert.deepStrictEqual(session.counters, { read: 0, scanned: 0, modules: 4 })

	// Same length and same modification time: only the content and the change time differ.
	const { atime, mtime } = fs.statSync(`${root}/src/B.sol`)
	fs.writeFileSync(`${root}/src/B.sol`, 'contract B {} // 2')
	fs.utimesSync(`${root}/src/B.sol`, atime, mtime)
	assert.strictEqual(run()[`${root}/src/B.sol`].rawCode, 'contract B {} // 2')
	assert.deepStrictEqual(session.counters, { read: 1, scanned: 1, modules: 4 })

	// Two more writes inside one racy window must both be seen.
	for (const text of ['contract B {} // 3', 'contract B {} // 4']) {
		fs.writeFileSync(`${root}/src/B.sol`, text)
		assert.strictEqual(run()[`${root}/src/B.sol`].rawCode, text)
	}
	// Text from the caller wins over the file, and its imports are followed.
	assert.ok(`${root}/src/C.sol` in run('import "./C.sol";'))
	// A closer package shadows the one that was found before.
	write(root, { 'src/node_modules/pkg/P.sol': 'contract Near {}' })
	const shadowed = run()
	assert.deepStrictEqual(shadowed[main].importedIds[1], `${root}/src/node_modules/pkg/P.sol`)
	assert.notStrictEqual(shadowed[main].code, cold[main].code)
	// Results belong to the caller.
	shadowed[main].importedIds.length = 0
	shadowed[main].code = ''
	assert.strictEqual(canonical(run()), canonical(engine.moduleFactorySync(main, code)))
	// A deleted module is an error that names its importer, not a stale success.
	fs.renameSync(`${root}/src/B.sol`, `${root}/src/Moved.sol`)
	assert.throws(run, (error) => error.code === 'UNREADABLE' && error.message.includes('src/A.sol'))
})

test('unreadable input is an error', () => {
	const root = freshRoot()
	write(root, { 'Bad.sol': Buffer.from([0x2f, 0x2f, 0xff]), 'Good.sol': '// \ufffd', 'dir/x': '' })
	const load = (name) => () => engine.moduleFactorySync(`${root}/Main.sol`, `import "./${name}";`)
	assert.strictEqual(codeOf(load('Bad.sol')), 'UNREADABLE')
	assert.strictEqual(codeOf(load('dir')), 'UNREADABLE')
	assert.strictEqual(codeOf(load('Good.sol')), 'no error', 'U+FFFD in the source itself is valid')
	assert.strictEqual(
		codeOf(() => engine.moduleFactorySync(`${root}/Main.sol`, 'import "nowhere/A.sol";')),
		'NOT_FOUND',
	)
	assert.throws(() => engine.moduleFactorySync('Main.sol', ''), TypeError)
	assert.throws(() => engine.moduleFactorySync(`${root}/Main.sol`, null), TypeError)
})

/** Each control breaks one rule of the engine. The suite is only worth its result if every one is caught. */
const CONTROLS = [
	['ignores block comments', 'String.raw`\\/\\*[\\s\\S]*?(?:\\*\\/|$)`,', ''],
	['ignores line comments', 'String.raw`\\/\\/[^\\n\\r]*`,', ''],
	['ignores strings', "].join('|'),", "].filter((part) => !/^[\"']/.test(part)).join('|'),"],
	['stops before the last import', 'code.lastIndexOf(KEYWORD)', 'code.indexOf(KEYWORD)'],
	['drops non-ASCII escapes', 'if (byte < 0x20 || byte > 0x7e) out +=', 'if (byte < 0x20) out +='],
	[
		'uses the first remapping, not the longest',
		'pairs.slice().sort((a, b) => b[0].length - a[0].length)',
		'pairs.slice()',
	],
	['keeps package links unresolved', 'own.isSymbolicLink() ||', 'own.isSymbolicLink() || true) return file\n\t\tif ('],
	['forgets libraries', 'i < this.libs.length', 'i < 0'],
]
const loadMutant = (from, to) => {
	const source = fs.readFileSync(enginePath, 'utf8')
	assert.ok(source.includes(from), `control does not apply: ${from}`)
	const mutant = new Module(enginePath, module)
	mutant.filename = enginePath
	mutant.paths = module.paths
	mutant._compile(
		source.replace(from, () => to),
		enginePath,
	)
	return mutant.exports
}
test('every negative control is caught', () => {
	checkProjects(loadMutant('', ''), range(1, 60))
	for (const [name, from, to] of CONTROLS) {
		const mutant = loadMutant(from, to)
		assert.throws(() => checkProjects(mutant, range(1, 60)), undefined, `control survived: engine ${name}`)
	}
})

if (native !== undefined) {
	test('original addon: same graphs on generated projects', async () => {
		for (const seed of range(1000, 1200)) {
			const project = createProject({ root: freshRoot(), seed, modules: 1 + (seed % 31) })
			const args = [project.entry, project.code, project.remappings, project.libs]
			const original = canonical(await native.moduleFactoryJs(...args))
			assert.strictEqual(original, canonical(project.expected), `oracle, seed ${seed}`)
			assert.strictEqual(canonical(await engine.moduleFactoryJs(...args)), original, `seed ${seed}`)
		}
	})

	test('original addon: agrees on every mutated import it accepts', async () => {
		const root = freshRoot()
		write(root, { 'a.sol': '', 'b.sol': '' })
		const rng = random(7)
		const TOKENS =
			'import|import |"./a.sol"|\'./b.sol\'|;| as | from |*|{|}|,|a|$c|\n|\r|\t|//|/*|*/|"|\'|\\|// import "./a.sol";\n|/* x */|important|x.y|1|contract C{}'.split(
				'|',
			)
		const FORMS = [
			['import', ' ', '"./a.sol"', ' ', ';'],
			['import', ' ', '{', 'a', ' as ', 'b2', '}', ' from ', '"./a.sol"', ';'],
			['import', ' ', '*', ' as ', 'b2', ' from ', "'./b.sol'", ';'],
			['import', '"./b.sol"', ' as ', 'a', ';'],
			['contract C', '{}'],
		]
		let accepted = 0
		for (let i = 0; i < 6000; i++) {
			let code = ''
			for (let n = 1 + rng.below(3); n > 0; n--) {
				const parts = rng.pick(FORMS).slice()
				for (let edits = rng.below(3); edits > 0; edits--) {
					parts.splice(rng.below(parts.length + 1), rng.below(2), ...(rng.chance(0.7) ? [rng.pick(TOKENS)] : []))
				}
				code += parts.join('') + (rng.chance(0.5) ? '\n' : '')
			}
			let original
			try {
				original = await native.resolveImportsJs(`${root}/Main.sol`, code)
			} catch {
				// The original parses the whole file, so it also rejects errors that have nothing to do with imports.
				continue
			}
			accepted++
			assert.deepStrictEqual(engine.resolveImportsSync(`${root}/Main.sol`, code), original, JSON.stringify(code))
		}
		assert.ok(accepted > 1000, `only ${accepted} mutated sources were valid`)
	})
}

;(async () => {
	let failed = 0
	for (const { name, run } of tests) {
		try {
			await run()
			console.log(`ok   ${name}`)
		} catch (error) {
			failed++
			console.log(`FAIL ${name}\n${error.stack}`)
		}
	}
	const host = `${process.platform}/${process.arch} node ${process.version}`
	console.log(
		`${tests.length - failed} of ${tests.length} passed on ${host}${native ? '' : ' (original addon not compared)'}`,
	)
	console.log(`temporary files are in ${base}`)
	process.exitCode = failed === 0 ? 0 : 1
})()
