// Run `sh build.sh` first. The comparisons need SOLC=<native solc 0.8.39>, and the last group
// also needs TEVM=<checkout with built packages>. Without them those tests are skipped.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSolface } from '../js/index.mjs'
import { fromSource } from '../js/plugin.mjs'
import { solcInput, verify } from '../js/verify.mjs'
import { lower } from '../lower.mjs'
import { fuzz, random } from './fuzz.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const wasm = fs.readFileSync(process.env.WASM ?? path.join(here, '../solface.wasm'))
const { SOLC, TEVM } = process.env
const fixtures = fs
	.readdirSync(path.join(here, 'fixtures'))
	.filter((f) => f.endsWith('.sol'))
	.map((f) => path.join(here, 'fixtures', f))

/** A solface instance over files that exist only in memory. */
const memory = (/** @type {Record<string, string>} */ files) =>
	createSolface(wasm, { readFile: (p) => files[p], stamp: (p) => files[p] })
const one = (source, options = {}) =>
	memory({ '/a.sol': `pragma solidity ^0.8.0;\n${source}` }).generate(['/a.sol'], { format: 'json', ...options })[
		'/a.sol'
	]
const abi = (source, name = 'A') => JSON.parse(one(source).code)[name].abi
const names = (source, name) => abi(source, name).map((x) => `${x.type} ${x.name}`)
const solc = (sources) => {
	const input = { language: 'Solidity', sources, settings: { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } } }
	return JSON.parse(
		spawnSync(SOLC, ['--standard-json'], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 2 ** 28 }).stdout,
	)
}
const failed = (output) => (output.errors ?? []).some((e) => e.severity === 'error')
const needSolc = { skip: SOLC ? false : 'SOLC is not set' }

test('one WebAssembly file without imports, so there is nothing to choose per platform', () => {
	const module = new WebAssembly.Module(wasm)
	assert.deepEqual(WebAssembly.Module.imports(module), [])
})

// See lower.mjs: these two instructions give wrong results in Node 26 on the newest ARM processors.
test('the build has no bulk memory instructions, and the loops that replace them are right', () => {
	assert.deepEqual(lower(wasm).found, [0, 0])
	const r = random(3)
	for (const sub of [10, 11]) {
		const body = [0x20, 0, 0x20, 1, 0x20, 2, 0xfc, sub, 0, ...(sub === 10 ? [0] : [])]
		const bytes = [
			0,
			0x61,
			0x73,
			0x6d,
			1,
			0,
			0,
			0,
			1,
			7,
			1,
			0x60,
			3,
			0x7f,
			0x7f,
			0x7f,
			0,
			3,
			2,
			1,
			0,
			5,
			3,
			1,
			0,
			1,
			7,
			9,
			2,
			1,
			0x66,
			0,
			0,
			1,
			0x6d,
			2,
			0,
			10,
			body.length + 4,
			1,
			body.length + 2,
			0,
			...body,
			0x0b,
		]
		const lowered = lower(Uint8Array.from(bytes))
		assert.equal(lowered.found[sub - 10], 1)
		const { f, m } = new WebAssembly.Instance(new WebAssembly.Module(lowered.wasm)).exports
		const real = new Uint8Array(m.buffer)
		const want = new Uint8Array(real.length).map(() => r(256))
		real.set(want)
		for (let i = 0; i < 5000; i++) {
			const [n, to] = [r(i % 2 ? 40 : 600), r(4000)]
			const x = sub === 11 ? r(1000) - 300 : i % 3 ? Math.max(0, to - 20 + r(40)) : r(4000)
			f(to, x, n)
			if (sub === 11) want.fill(x & 255, to, to + n)
			else want.copyWithin(to, x, x + n)
			assert.equal(Buffer.compare(real.subarray(0, 5000), want.subarray(0, 5000)), 0, `${sub} ${to} ${x} ${n}`)
		}
	}
})

test('used errors and events are listed only when they can be reached', () => {
	const file =
		'error X(uint a); error Y(); event Z(bool indexed b); library L { error Q(); function q(uint8) internal { emit Z(true); } function q(bool) internal { revert Q(); } }'
	assert.deepEqual(names(`${file} contract A { function f() external { L.q(1); } }`), ['event Z', 'function f'])
	assert.deepEqual(names(`${file} contract A { function f() external { L.q(true); } }`), ['error Q', 'function f'])
	assert.deepEqual(names(`${file} contract A { function f() internal { revert X(1); } }`), [])
	assert.deepEqual(names(`${file} contract A { function f() external pure returns (bytes4) { return Y.selector; } }`), [
		'function f',
	])
	assert.deepEqual(names(`${file} contract A { function f() external pure { require(false, Y()); } }`), [
		'error Y',
		'function f',
	])
})

test('a file that source alone cannot decide goes to the compiler', () => {
	const reason = (source, options) => one(source, options).reason ?? 'decided'
	assert.match(reason('contract A { function f() external { nothing(); } }'), /unknown name/)
	assert.match(reason('contract A is B {}'), /./)
	assert.match(reason('contract A { function f( }'), /line 2/)
	assert.match(reason('error E();'), /no contract/)
	assert.match(reason('import "./gone.sol"; contract A {}'), /cannot read/)
	assert.match(reason('import "gone/x.sol"; contract A {}'), /cannot find import/)
	assert.match(reason('contract A {}', { solc: '0.7.6' }), /only solc 0\.8/)
	const files = { '/a.sol': 'pragma solidity 0.8.20; contract A {}', '/b.sol': 'contract A {}' }
	const r = memory(files).generate(['/a.sol', '/b.sol', 'C:/c.sol'], { format: 'json' })
	assert.match(r['/a.sol'].reason, /does not admit solc 0\.8\.39/)
	assert.match(r['/b.sol'].reason, /no version pragma/)
	assert.match(r['C:/c.sol'].reason, /POSIX/)
	assert.ok(memory(files).generate(['/a.sol'], { format: 'json', solc: '0.8.20' })['/a.sol'].code)
})

test('imports follow the rules of @tevm/resolutions', () => {
	const c = (name, imports = '') => `pragma solidity ^0.8.0; ${imports} contract ${name} {}`
	const files = {
		'/app/a.sol': `${c('A', 'import "x/X.sol"; import {B as C} from "./sub/b.sol";')} contract D is C, X {}`,
		'/app/sub/b.sol': c('B'),
		'/node_modules/x/X.sol': c('X'),
		'/lib/x/X.sol': c('X'),
		'/map/one/X.sol': c('X'),
		'/map/two/X.sol': c('X'),
	}
	const at = (options) => memory(files).generate(['/app/a.sol'], { format: 'json', ...options })['/app/a.sol']
	assert.deepEqual(at().inputs, ['/app/a.sol', '/app/sub/b.sol', '/node_modules/x/X.sol'])
	assert.ok(at({ remappings: { x: '/map/one', 'x/': '/map/two/' } }).inputs.includes('/map/two/X.sol'))
	delete files['/node_modules/x/X.sol']
	assert.ok(at({ libs: ['/lib'] }).inputs.includes('/lib/x/X.sol'))
	files['/app/a.sol'] = c('A', 'import "x/../../secret.sol";')
	files['/secret.sol'] = c('S')
	assert.match(at({ remappings: { 'x/': '/map/two/' } }).reason, /escapes remapping target/)
})

test('an edit is seen, in the file and in what it imports', () => {
	const files = {
		'/a.sol': 'pragma solidity ^0.8.0; import "./b.sol"; contract A is B {}',
		'/b.sol': 'pragma solidity ^0.8.0; contract B { uint public x; }',
	}
	const s = memory(files)
	const get = () => JSON.parse(s.generate(['/a.sol'], { format: 'json' })['/a.sol'].code).A.abi.map((x) => x.name)
	assert.deepEqual(get(), ['x'])
	files['/b.sol'] = files['/b.sol'].replace('x;', 'y;')
	assert.deepEqual(get(), ['y'])
})

test('damaged and hostile input never crashes, and never beats the compiler', needSolc, () => {
	const deep = [
		`contract A { uint x = ${'('.repeat(1e5)}1${')'.repeat(1e5)}; }`,
		`contract A { function f() external { ${'{'.repeat(1e5)}`,
		`contract A { uint x = 1${' + 1'.repeat(2e4)}; }`,
		`contract A { uint${'[]'.repeat(5e4)} x; }`,
		'contract A { string s = "\\',
		'/*',
		'/// @',
		'\u0000\ufeff',
		`contract A { ${'function f() external {} '.repeat(3000)} }`,
	]
	for (const source of deep) {
		const r = one(source)
		assert.ok(r.code !== undefined || r.reason, source.slice(0, 40))
	}
	assert.match(one(deep[0]).reason, /nested|deep|long/)
	const r = random(7)
	const texts = fixtures.map((f) => fs.readFileSync(f, 'utf8'))
	let valid = 0
	for (let i = 0; i < 400; i++) {
		const t = texts[i % texts.length]
		const at = r(t.length)
		const n = 1 + r(i % 3 ? 6 : 60)
		const from = r(t.length)
		const text = t.slice(0, at) + (i % 2 ? t.slice(from, from + n) : '') + t.slice(at + (i % 4 < 2 ? n : 0))
		const result = memory({ '/a.sol': text }).generate(['/a.sol'], { format: 'json' })['/a.sol']
		const output = solc({ '/a.sol': { content: text } })
		if (failed(output) || result.code === undefined) continue
		valid++
		assert.equal(result.code, JSON.stringify(output.contracts['/a.sol']), text)
	}
	assert.ok(valid > 20, `only ${valid} damaged files were still valid`)
})

test('fixtures equal the compiler', needSolc, () => {
	const s = createSolface(wasm)
	const results = s.generate(fixtures, { format: 'json' })
	const output = JSON.parse(
		spawnSync(SOLC, ['--standard-json'], { input: JSON.stringify(solcInput(results, s.source)), encoding: 'utf8' })
			.stdout,
	)
	assert.equal(failed(output), false, JSON.stringify(output.errors))
	for (const f of fixtures) assert.equal(results[f].code, JSON.stringify(output.contracts[f]), f)
})

test('random programs equal the compiler, and the comparison can fail', needSolc, async () => {
	const good = await fuzz(120, 5000)
	assert.equal(good.wrong, 0, `seeds ${good.seeds}`)
	assert.ok(good.equal > 60, JSON.stringify(good))
	const bad = await fuzz(12, 5000, {
		corrupt: (code) => code.replace(/"type":"(function|error|event)"/, '"type":"wrong"'),
	})
	assert.ok(bad.wrong > 0)
})

test('verification reports compile errors and disagreement', needSolc, async () => {
	const files = {
		'/a.sol': 'pragma solidity ^0.8.0; contract A { function f() external pure returns (uint) { return 1; } }',
	}
	const s = memory(files)
	const good = s.generate(['/a.sol'], { format: 'json' })
	assert.deepEqual((await verify(good, s.source, { solcPath: SOLC })).different, [])
	const tampered = { '/a.sol': { ...good['/a.sol'], code: good['/a.sol'].code.replace('pure', 'view') } }
	assert.deepEqual((await verify(tampered, s.source, { solcPath: SOLC })).different, ['/a.sol'])
	files['/a.sol'] = files['/a.sol'].replace('return 1', 'return "one"')
	const broken = s.generate(['/a.sol'], { format: 'json' })
	assert.ok(broken['/a.sol'].code, 'a type error inside a body is not seen by the fast path')
	assert.match((await verify(broken, s.source, { solcPath: SOLC })).errors[0], /not implicitly convertible/)
})

test('the plugin answers first, falls back, and still fails a broken build', needSolc, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solface-'))
	const write = (name, text) => {
		fs.writeFileSync(path.join(dir, name), `pragma solidity ^0.8.0;\n${text}`)
		return path.join(dir, name)
	}
	const good = write('Good.sol', 'contract Good { function f() external {} }')
	const script = write('Run.s.sol', 'contract Run {}')
	const odd = write('Odd.sol', 'contract Odd { function f() external { nothing(); } }')
	const written = write('Written.sol', 'contract Written {}')
	fs.writeFileSync(`${written}.ts`, '')
	const asked = []
	const inner = {
		name: 'inner',
		loadInclude: (id) => !fs.existsSync(`${id}.ts`),
		load: (id) => {
			asked.push(path.basename(id))
			return 'from the compiler'
		},
	}
	const watched = []
	const context = { addWatchFile: (f) => watched.push(f), meta: { watchMode: false } }
	const build = async (files) => {
		const plugin = fromSource(inner, { wasm, solcPath: SOLC })
		await plugin.buildStart.call(context)
		const out = []
		for (const f of files) out.push(await plugin.load.call(context, f))
		await plugin.buildEnd.call(context)
		return out
	}
	const [code, ...others] = await build([good, script, odd, written, path.join(dir, 'other.js')])
	assert.match(code, /export const Good = createContract/)
	assert.deepEqual(asked, ['Run.s.sol', 'Odd.sol', 'Written.sol', 'other.js'])
	assert.ok(others.every((x) => x === 'from the compiler'))
	assert.deepEqual(watched, [good])
	const bad = write('Bad.sol', 'contract Bad { function f() external { uint8 x = "text"; } }')
	await assert.rejects(build([good, bad]), /Compilation failed[\s\S]*Bad\.sol/)
})

test('a check that cannot run fails a build, and only reports in development', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solface-'))
	const file = path.join(dir, 'A.sol')
	fs.writeFileSync(file, 'pragma solidity ^0.8.0; contract A {}')
	const saved = console.error
	const reports = []
	console.error = (e) => reports.push(String(e))
	try {
		for (const watchMode of [false, true]) {
			const context = { addWatchFile() {}, meta: { watchMode } }
			const plugin = fromSource({ name: 'inner', load() {} }, { wasm, solcPath: path.join(dir, 'no-solc') })
			await plugin.buildStart.call(context)
			assert.match(await plugin.load.call(context, file), /createContract/)
			await new Promise((resolve) => setTimeout(resolve, 200))
			if (watchMode) assert.match(reports.join(), /ENOENT/)
			else await assert.rejects(plugin.buildEnd.call(context), /ENOENT/)
		}
	} finally {
		console.error = saved
	}
	assert.equal(reports.length, 1)
})

test('equals the original bundler byte for byte in every format', {
	skip: TEVM && SOLC ? false : 'TEVM is not set',
}, async () => {
	const [{ bundler }, { createCache }, { defaultConfig }] = await Promise.all(
		['base-bundler', 'bundler-cache', 'config'].map((p) => import(`${TEVM}/packages/${p}/dist/index.js`)),
	)
	const { createRequire } = await import('node:module')
	const compiler = createRequire(`${TEVM}/packages/unplugin/package.json`)('solc')
	const fao = {
		existsSync: fs.existsSync,
		readFile: fs.promises.readFile,
		readFileSync: fs.readFileSync,
		writeFileSync: fs.writeFileSync,
		statSync: fs.statSync,
		stat: fs.promises.stat,
		mkdirSync: fs.mkdirSync,
		mkdir: fs.promises.mkdir,
		writeFile: fs.promises.writeFile,
		exists: async (p) => fs.existsSync(p),
	}
	const quiet = { error() {}, warn() {}, info() {}, log() {} }
	const cache = createCache(fs.mkdtempSync(path.join(os.tmpdir(), 'solface-')), fao, here)
	const original = bundler(
		{ ...defaultConfig, remappings: {}, libs: [] },
		quiet,
		fao,
		compiler,
		cache,
		'@tevm/contract',
	)
	const s = createSolface(wasm)
	const methods = { mjs: 'resolveEsmModule', cjs: 'resolveCjsModule', ts: 'resolveTsModule', dts: 'resolveDts' }
	for (const [format, method] of Object.entries(methods)) {
		const results = s.generate(fixtures, { format })
		for (const f of fixtures)
			assert.equal(results[f].code, (await original[method](f, here, false, false)).code, `${f} ${format}`)
	}
})
