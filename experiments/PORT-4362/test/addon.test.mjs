// Behaviour of the addon and of its JavaScript fallback. Run with plain `node`, in any runtime.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { inspectElf } from './elf.mjs'

const require = createRequire(import.meta.url)
const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', 'package')
const addonPath = join(pkg, 'prebuilds', `linux-${process.arch}.node`)
const addon = require(addonPath)
const portable = require(join(pkg, 'portable.js'))
const engines = { addon, portable }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'sol-imports-')))
const write = (path, text) => {
	mkdirSync(dirname(join(root, path)), { recursive: true })
	writeFileSync(join(root, path), text)
}
write('Main.sol', '')
write('Dep.sol', 'contract Dep {}')
write('lib/pkg/src/A.sol', 'import "./B.sol"; contract A {}')
write('lib/pkg/src/B.sol', 'contract B {}')
write("lib/it's é/Q.sol", 'contract Q {}')
write('outside/X.sol', 'contract X {}')
write('store/p@1/T.sol', 'import "@s/p/sub/U.sol"; import "../p@1/T.sol";')
write('store/p@1/sub/U.sol', '')
write('store/p@1/node_modules/@s/p/sub/U.sol', 'contract Nested {}')
write('bad/utf8.sol', Buffer.from([0x2f, 0x2f, 0xff]))
write('bad/Unclosed.sol', 'contract C {\n  /* é */ "')
write('Ring.sol', 'import "./Ring2.sol";')
write('Ring2.sol', 'import "./Ring.sol"; import "./Main.sol";')
symlinkSync('../outside', join(root, 'lib/out'))
symlinkSync('../../../outside', join(root, 'lib/pkg/src/esc'))
symlinkSync('A.sol', join(root, 'lib/pkg/src/Link.sol'))
symlinkSync('nowhere', join(root, 'lib/pkg/src/dangling'))
mkdirSync(join(root, 'node_modules/@s'), { recursive: true })
symlinkSync('../../store/p@1', join(root, 'node_modules/@s/p'))
symlinkSync('loop', join(root, 'node_modules/loop'))
process.chdir(root)

const main = join(root, 'Main.sol')
const src = '$/lib/pkg/src/'
const pkgMap = [['pkg/', `${root}/lib/pkg/src/`]]
const a = [`${src}A.sol`, `${src}B.sol`]
// name: [source, remappings, libs, ids in breadth-first order | error pattern]
const cases = {
	'no imports': ['contract C {}', [], [], []],
	'byte order mark and CRLF': ['\ufeffpragma solidity 1;\r\nimport "./Dep.sol";\r\n', [], [], ['$/Dep.sol']],
	'duplicates and self import': [
		'import "./Dep.sol"; import {Dep} from "././Dep.sol"; import "./Main.sol";',
		[],
		[],
		['$/Dep.sol'],
	],
	cycle: ['import "./Ring.sol";', [], [], ['$/Ring.sol', '$/Ring2.sol']],
	'parent of the root': [`import "${'../'.repeat(40)}${root.slice(1)}/Dep.sol";`, [], [], ['$/Dep.sol']],
	'legacy syntax in a body': [
		'import "./Dep.sol"; contract M { uint x = uint(-1); function f() { assembly { c := chainid } } }',
		[],
		[],
		['$/Dep.sol'],
	],
	'absolute remapping': ['import "pkg/A.sol";', pkgMap, [], a],
	'relative remapping': ['import "pkg/A.sol";', [['pkg/', 'lib/pkg/src/']], [], a],
	'remapping target with dots': ['import "pkg/A.sol";', [['pkg/', `${root}/./lib/../lib//pkg/src`]], [], a],
	'remapping of one file': ['import "a.sol";', [['a.sol', `${root}/lib/pkg/src/A.sol`]], [], a],
	'longest prefix wins': [
		'import "p/q/X.sol";',
		[
			['p/', `${root}/lib/`],
			['p/q/', `${root}/outside/`],
			['p/q/', '/none/'],
		],
		[],
		['$/outside/X.sol'],
	],
	'dots inside a remapping': ['import "pkg/x/../A.sol";', pkgMap, [], a],
	'link inside a remapping': ['import "pkg/Link.sol";', pkgMap, [], [`${src}Link.sol`, `${src}B.sol`]],
	'relative import beats a remapping': ['import "./Dep.sol";', [['./', '/none/']], [], ['$/Dep.sol']],
	'node_modules through a link': [
		'import "@s/p/T.sol";',
		[],
		[],
		['$/store/p@1/T.sol', '$/store/p@1/node_modules/@s/p/sub/U.sol'],
	],
	'lib directory': ['import "A.sol";', [], [`${root}/lib/pkg/src`], a],
	'relative lib directory': ['import "A.sol";', [], ['none', 'lib/pkg/src/'], a],
	'lib directory through a link': ['import "X.sol";', [], ['lib/out'], ['$/outside/X.sol']],
	'absolute import': [`import "${root}/Dep.sol";`, [], [], ['$/Dep.sol']],
	'quotes and UTF-8 in a path': [
		"import 'it\\'s \\u00e9/Q.sol'; import \"it's \\xc3\\xa9/Q.sol\";",
		[],
		['lib'],
		["$/lib/it's é/Q.sol"],
	],
	'dots leave a remapping': [
		'\nimport "pkg/../Dep.sol";',
		pkgMap,
		[],
		/^Import "pkg\/\.\.\/Dep\.sol" leaves its remapping target\n {4}at \$\/Main\.sol:2:8$/,
	],
	'link leaves a remapping': ['import "pkg/esc/X.sol";', pkgMap, [], /leaves its remapping target/],
	'missing file behind a link that leaves': ['import "pkg/esc/none/X.sol";', pkgMap, [], /leaves its remapping target/],
	'dangling link in a remapping': [
		'import "pkg/dangling/X.sol";',
		pkgMap,
		[],
		/^Cannot resolve import "pkg\/dangling\/X\.sol": file not found/,
	],
	'backslashes are not separators': [
		'import "pkg/..\\\\..\\\\Dep.sol";',
		pkgMap,
		[],
		/^Cannot read \$\/lib\/pkg\/src\/\.\.\\\.\.\\Dep\.sol: file not found/,
	],
	'missing relative file': [
		'/* é */ import {A} from "./None.sol";',
		[],
		[],
		/^Cannot read \$\/None\.sol: file not found\n {4}at \$\/Main\.sol:1:25$/,
	],
	'missing package': [
		'import "none/None.sol";',
		[],
		['lib', 'x'],
		/^Cannot find import "none\/None\.sol" in node_modules or in 2 lib path\(s\)/,
	],
	'missing file in a package': ['import "@s/p/None.sol";', [], [], /^Cannot find import/],
	'link loop': ['import "loop/A.sol";', [], [], /^Cannot resolve import "loop\/A\.sol": too many symbolic links/],
	directory: ['import "./lib";', [], [], /^Cannot read \$\/lib: not a regular file/],
	'file used as a directory': ['import "./Dep.sol/A.sol";', [], [], /a parent of this path is not a directory/],
	'invalid UTF-8': [
		'import "./bad/utf8.sol";',
		[],
		[],
		/^Cannot read \$\/bad\/utf8\.sol: not valid UTF-8\n {4}at \$\/Main\.sol/,
	],
	'unterminated string in a dependency': [
		'import "./bad/Unclosed.sol";',
		[],
		[],
		/^Cannot scan Solidity source: unterminated string literal\n {4}at \$\/bad\/Unclosed\.sol:2:11$/,
	],
	'malformed import': [
		'import "./Dep.sol" contract',
		[],
		[],
		/^Cannot scan Solidity source: malformed import directive\n {4}at \$\/Main\.sol:1:20$/,
	],
	'NUL in an import': ['import "a\\x00b";', [], [], /^Cannot resolve import .*: system error 22/],
}

const local = (value) => JSON.parse(JSON.stringify(value).replaceAll(JSON.stringify(root).slice(1, -1), '$'))
const outcome = (run) => {
	try {
		return { value: local(run()) }
	} catch (error) {
		return { error: { ...local({ ...error }), message: error.message.replaceAll(root, '$') } }
	}
}

for (const [name, engine] of Object.entries(engines)) {
	for (const [title, [code, remappings, libs, expected]] of Object.entries(cases)) {
		test(`${name}: ${title}`, async () => {
			const { value, error } = outcome(() => engine.moduleFactorySync(main, code, remappings, libs))
			if (expected instanceof RegExp) {
				assert.match(error?.message ?? '(resolved)', expected)
				assert.equal(error.code, 'ERR_SOLIDITY_IMPORT')
				await assert.rejects(engine.moduleFactoryJs(main, code, remappings, libs), { code: 'ERR_SOLIDITY_IMPORT' })
				return
			}
			assert.equal(error, undefined, error?.message)
			assert.deepEqual(Object.keys(value), ['$/Main.sol', ...expected])
			for (const [id, module] of Object.entries(value)) {
				assert.equal(module.id, id)
				assert.equal(module.rawCode, id === '$/Main.sol' ? local(code) : readFileSync(id.replace('$', root), 'utf8'))
				assert.ok(module.importedIds.every((target) => target in value))
			}
			// The rewritten code imports exactly the resolved files.
			for (const { id, code: rewritten, importedIds } of Object.values(
				engine.moduleFactorySync(main, code, remappings, libs),
			)) {
				const again = engine.resolveImportsSync(id, rewritten).map(({ absolute }) => absolute)
				assert.deepEqual(
					again,
					importedIds.map((path) => realpathSync(path)),
				)
			}
			assert.deepEqual(local(await engine.moduleFactoryJs(main, code, remappings, libs)), value)
			assert.deepEqual(
				local(await engine.resolveImportsJs(main, code, remappings, libs)).map(({ absolute }) => absolute),
				value['$/Main.sol'].importedIds,
			)
		})
	}

	test(`${name}: rejects wrong arguments`, () => {
		for (const args of [
			[],
			[main],
			[main, 1],
			[main, '', {}],
			[main, '', [['a']]],
			[main, '', [['a', 1]]],
			[main, '', [], 'lib'],
			[main, '', [], [1]],
		]) {
			assert.throws(() => engine.moduleFactorySync(...args), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' })
		}
		assert.deepEqual(Object.keys(engine.moduleFactorySync(main, '', null, undefined)), [main])
	})
}

/** Writes a random package tree. Returns the entry. */
const randomTree = (seed) => {
	let state = seed
	const pick = (n) => {
		state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9
		return ((state ^ (state >>> 13)) >>> 0) % n
	}
	const dirs = ['src', 'src/a', 'src/a/b', 'node_modules/@x/y', 'node_modules/z/c', 'lib/m/src', 'lib/n']
	const files = Array.from({ length: 24 }, (_, n) => `${dirs[pick(dirs.length)]}/F${n}.sol`)
	const spell = (from, to) => {
		const up = dirname(from)
			.split('/')
			.map(() => '..')
			.join('/')
		if (to.startsWith('node_modules/') && pick(2)) return to.slice(13)
		if (to.startsWith('lib/m/src/') && pick(2)) return `m/${to.slice(10)}`
		if (to.startsWith('lib/') && pick(2)) return to.slice(4)
		return pick(12) ? `${pick(2) ? './' : ''}${up}/${pick(3) ? '' : './/'}${to}` : `./missing${pick(9)}.sol`
	}
	const noise = [
		'// import "./no.sol";\n',
		'/* import "./no.sol"; { */',
		'contract C { string s = "}{"; }',
		'pragma solidity ^0.8.0;',
		'uint constant é = 1;',
		'string constant s = \'import "./no.sol";\';',
	]
	for (const file of files) {
		const parts = Array.from({ length: pick(4) }, () => {
			const path = spell(file, files[pick(files.length)])
			return [
				`import "${path}";`,
				`import '${path}' as X;`,
				`import * as Y from "${path}";`,
				`import {A, B as C} from "${path}";`,
			][pick(4)]
		})
		for (let n = pick(4); n > 0; n--) parts.splice(pick(parts.length + 1), 0, noise[pick(noise.length)])
		write(`t${seed}/${file}`, parts.join(pick(2) ? '\n' : ' '))
	}
	return files.map((file) => join(root, `t${seed}`, file))
}

const compare = (left, right, trees) => {
	const seen = { resolved: 0, refused: 0, differences: [] }
	for (let seed = 1; seed <= trees; seed++) {
		const entries = existsSync(join(root, `t${seed}`)) ? compare.entries[seed] : randomTree(seed)
		compare.entries[seed] = entries
		const base = join(root, `t${seed}`)
		for (const entry of entries) {
			const args = [entry, readFileSync(entry, 'utf8'), [['m/', `${base}/lib/m/src/`]], [`${base}/lib`]]
			const [x, y] = [left, right].map((engine) => outcome(() => engine.moduleFactorySync(...args)))
			seen[x.error ? 'refused' : 'resolved']++
			if (JSON.stringify(x) !== JSON.stringify(y)) seen.differences.push(entry)
		}
	}
	return seen
}
compare.entries = {}

test('fuzz: addon and fallback agree on random trees, including errors and key order', () => {
	const { resolved, refused, differences } = compare(addon, portable, 60)
	assert.deepEqual(differences, [])
	assert.ok(resolved > 200 && refused > 200, `both outcomes are exercised: ${resolved} resolved, ${refused} refused`)
})

test('negative control: the comparison notices an engine that scans inside comments', () => {
	const naive = {
		moduleFactorySync: (path, code, ...rest) =>
			portable.moduleFactorySync(path, code.replace('/* import "./no.sol"; { */', 'import "./no.sol";'), ...rest),
	}
	assert.ok(compare(addon, naive, 60).differences.length > 20)
})

test('addon: many overlapping calls share the thread pool', async () => {
	const entries = randomTree(1)
	const args = (entry) => [entry, readFileSync(entry, 'utf8'), [['m/', `${root}/t1/lib/m/src/`]], [`${root}/t1/lib`]]
	const wanted = entries.map((entry) => JSON.stringify(outcome(() => addon.moduleFactorySync(...args(entry)))))
	const calls = Array.from({ length: 20 }, () => entries).flat()
	const got = await Promise.all(
		calls.map((entry) =>
			addon.moduleFactoryJs(...args(entry)).then(
				(value) => outcome(() => value),
				(error) =>
					outcome(() => {
						throw error
					}),
			),
		),
	)
	for (const [n, value] of got.entries()) assert.equal(JSON.stringify(value), wanted[n % entries.length])
})

test('addon: loads in worker threads and survives their termination mid-call', async () => {
	const source = `
		const { parentPort, workerData } = require('node:worker_threads')
		const addon = require(workerData.addonPath)
		for (let n = 0; n < 50; n++) addon.moduleFactoryJs(workerData.main, 'import "./Dep.sol";')
		parentPort.postMessage(Object.keys(addon.moduleFactorySync(workerData.main, 'import "./Dep.sol";')).length)`
	for (let n = 0; n < 8; n++) {
		const worker = new Worker(source, { eval: true, workerData: { addonPath, main } })
		assert.equal(await new Promise((resolve, reject) => worker.once('message', resolve).once('error', reject)), 2)
		await worker.terminate()
	}
	assert.equal(Object.keys(addon.moduleFactorySync(main, 'import "./Dep.sol";')).length, 2)
})

for (const arch of ['arm64', 'x64']) {
	test(`linux-${arch}.node depends on nothing but Node-API`, () => {
		const elf = inspectElf(join(pkg, 'prebuilds', `linux-${arch}.node`))
		assert.equal(elf.arch, arch)
		assert.deepEqual(elf.needed, [])
		assert.deepEqual(
			elf.imports.filter((name) => !name.startsWith('napi_')),
			[],
		)
		assert.deepEqual(elf.exports, ['napi_register_module_v1', 'node_api_module_get_api_version_v1'])
		assert.equal(elf.align, 65536)
		for (const trait of [
			'writableAndExecutable',
			'hasThreadLocals',
			'executableStack',
			'hasPackedRelocations',
			'hasVersionedImports',
		]) {
			assert.equal(elf[trait], false, trait)
		}
	})
}
