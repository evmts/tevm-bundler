import assert from 'node:assert/strict'
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildOnce, createConfig, createProject } from '../lib/watchApp.js'
import { requireFrom, solcPath, workspace } from '../src/deps.js'
import { explainLayoutChange } from '../src/runtime.js'
import { createSession } from '../src/session.js'
import { createSolcHost } from '../src/solcHost.js'

const template = fileURLToPath(new URL('../demo/app', import.meta.url))
const { bundler } = await workspace('base-bundler')
const { createCache } = await workspace('bundler-cache')
const { defaultConfig } = await workspace('config')
const { fao } = await import('./fao.mjs')
const solc = requireFrom('packages/base-bundler')('solc')
const quiet = { ...console, error: () => {}, warn: () => {} }

const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
let directory = ''
/** @type {ReturnType<typeof createSession>} */
let session

before(async () => {
	directory = await createProject('session', template)
	session = createSession({ config: defaultConfig, cwd: directory, contractPackage: '@tevm/contract', live: true })
})
after(() => session.close())

const write = async (/** @type {string} */ name, /** @type {string} */ body) => {
	const path = join(directory, name)
	await writeFile(path, header + body)
	return path
}
const compile = async (/** @type {string} */ name, /** @type {string} */ body) => {
	const result = await session.request(await write(name, body))
	assert.equal(result.failures, undefined, JSON.stringify(result.failures))
	return /** @type {any} */ (result.hot)
}

test('modules are byte-identical to the ones the current pipeline generates', async () => {
	const files = [
		join(directory, 'contracts/Vault.s.sol'),
		join(directory, 'contracts/Owned.sol'),
		await write(
			'Names.s.sol',
			'library Lib { function f() external pure returns (uint) { return 1; } }\ninterface class { function g() external; }\ncontract artifacts { function h() external pure returns (uint) { return Lib.f(); } }',
		),
		await write(
			'Docs.sol',
			'/// @notice hi\ncontract Docs { event E(uint a) anonymous; /// @notice yo\nfunction f() external {} }',
		),
	]
	const current = bundler(defaultConfig, quiet, fao, solc, createCache('.tevm', fao, directory), '@tevm/contract')
	for (const live of [true, false]) {
		const candidate = createSession({ config: defaultConfig, cwd: directory, contractPackage: '@tevm/contract', live })
		const before = candidate.stats.compiles
		const results = await Promise.all(files.map((file) => candidate.request(file)))
		assert.equal(candidate.stats.compiles - before, 1, 'one solc run for the whole burst')
		for (const [i, file] of files.entries()) {
			const expected = await current.resolveEsmModule(file, directory, false, file.endsWith('.s.sol'))
			assert.equal(results[i].code, expected.code, file)
		}
		await candidate.close()
	}
})

test('a production bundle is byte-identical to the one the current plugin builds', async () => {
	const bundles = []
	const home = process.cwd()
	process.chdir(directory)
	for (const engine of /** @type {const} */ (['current', 'session'])) {
		const stats = await buildOnce(createConfig(directory, engine, './main.js', { hot: false, cache: false }))
		assert.equal(stats.hasErrors(), false, stats.toString('errors-only'))
		bundles.push(await fao.readFile(join(directory, 'dist/main.js'), 'utf8'))
	}
	process.chdir(home)
	assert.equal(bundles[1], bundles[0])
})

test("webpack's persistent cache avoids solc on restart and notices edits and new settings", async () => {
	const project = await createProject('persistent', template)
	const cache = { type: 'filesystem', cacheDirectory: join(project, '.webpack') }
	const build = async () => {
		const stats = await buildOnce(createConfig(project, 'live', './entry-live.js', { cache }))
		assert.equal(stats.hasErrors(), false, stats.toString('errors-only'))
		const { builtModules, modules } = stats.compilation
		const vault = [...modules].find((module) => /Vault\.s\.sol$/.test(module.identifier()))
		assert.ok(vault)
		return builtModules.has(vault)
	}
	// webpack distrusts files that changed in the last seconds.
	await new Promise((resolve) => setTimeout(resolve, 2500))
	assert.equal(await build(), true)
	assert.equal(await build(), false)
	const fees = join(project, 'contracts/Fees.sol')
	await writeFile(fees, (await fao.readFile(fees, 'utf8')).replace('/ 100', '/ 10'))
	assert.equal(await build(), true)
	await writeFile(join(project, 'remappings.txt'), '@x/=x/\n')
	assert.equal(await build(), true)
})

test('a broken file fails only its importers, with its position', async () => {
	const broken = await write('Broken.sol', 'contract Broken { uint x = "é" }')
	const importer = await write('Importer.sol', 'import "./Broken.sol";\ncontract Importer {}')
	const fine = await write('Fine.sol', 'contract Fine {}')
	const [bad, good] = await Promise.all([session.request(importer), session.request(fine)])
	assert.match(String(good.code), /export const Fine/)
	assert.deepEqual(
		bad.failures?.map(({ file, line }) => ({ file, line })),
		[{ file: broken, line: 3 }],
	)
	assert.ok(bad.files.includes(broken), 'the broken import is watched')
})

test('a missing import is reported as something to wait for', async () => {
	const importer = await write('Needs.sol', 'import "./Later.sol";\ncontract Needs is Later {}')
	const failed = await session.request(importer)
	assert.deepEqual(failed.missing, [join(directory, 'Later.sol')])
	await write('Later.sol', 'contract Later {}')
	assert.match(String((await session.request(importer)).code), /export const Needs/)
	await rename(join(directory, 'Later.sol'), join(directory, 'Gone.sol'))
	assert.ok((await session.request(importer)).failures, 'nothing stale is served')
})

const layoutCases = [
	['appended variable', 'uint a;', 'uint a; uint b;', 0],
	['comment and function only', 'uint a;', '/* x */ uint a; function f() external {}', 0],
	['variable that fits into free space', 'uint8 a; uint b;', 'uint8 a; uint8 c; uint b;', 0],
	['inserted variable', 'uint a; uint b;', 'uint a; uint c; uint b;', 1],
	['swapped variables of one type', 'uint a; uint b;', 'uint b; uint a;', 2],
	['removed variable', 'uint a; uint b;', 'uint a;', 1],
	['changed type of equal size', 'uint a;', 'int a;', 1],
	['reordered enum', 'enum E { X, Y } E e;', 'enum E { Y, X } E e;', 1],
	['extended enum behind a mapping', 'enum E { X } mapping(uint => E) e;', 'enum E { X, Y } mapping(uint => E) e;', 1],
	[
		'reordered struct in a mapping',
		'struct S { uint a; uint b; } mapping(uint => S) s;',
		'struct S { uint b; uint a; } mapping(uint => S) s;',
		1,
	],
	[
		'recursive struct, unchanged',
		'struct S { uint a; mapping(uint => S) s; } S s;',
		'struct S { uint a; mapping(uint => S) s; } S s; uint z;',
		0,
	],
	['changed user-defined value type', 'type T is uint128; T t;', 'type T is int128; T t;', 1],
	[
		'changed ERC-7201 namespace',
		'/// @custom:storage-location erc7201:x\nstruct N { uint a; }',
		'/// @custom:storage-location erc7201:x\nstruct N { int a; }',
		1,
	],
]
for (const [title, before, after, reasons] of layoutCases) {
	test(`layout: ${title} ${reasons ? 'is refused' : 'is accepted'}`, async () => {
		const old = await compile('Layout.sol', `contract C { ${before} }`)
		const next = await compile('Layout.sol', `\n\ncontract Unrelated {}\ncontract C { ${after} }`)
		const found = explainLayoutChange(old.C.layout, next.C.layout)
		assert.equal(found.length, reasons, found.join('\n'))
	})
}

test('changed initial values are noticed, changed function bodies are not', async () => {
	const body = (/** @type {number} */ value, /** @type {string} */ f) =>
		`contract C { uint a = ${value}; uint immutable b; constructor(uint x) { b = x; } function f() external view returns (uint) { ${f} } }`
	const one = await compile('Init.sol', body(5, 'return b;'))
	const two = await compile('Init.sol', body(5, 'uint c; for (uint i; i < 9; i++) c += b * i; return c;'))
	const three = await compile('Init.sol', body(6, 'return b;'))
	assert.equal(two.C.init, one.C.init)
	assert.notEqual(three.C.init, one.C.init)
})

test('a dead solc worker fails its callers and is replaced', async () => {
	const host = createSolcHost({ solcPath, worker: true })
	const input = {
		language: 'Solidity',
		sources: { 'A.sol': { content: `${header}contract A {}` } },
		settings: { outputSelection: { '*': { '*': ['abi'] } } },
	}
	const doomed = host.compile(input)
	await Promise.all([assert.rejects(doomed), host.close()])
	assert.ok((await host.compile(input)).contracts['A.sol'].A)
	await host.close()
})
