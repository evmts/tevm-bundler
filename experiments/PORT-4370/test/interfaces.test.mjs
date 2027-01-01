import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compile, emit } from '../bench/reference.mjs'
import { createSession, FORMATS } from '../src/index.mjs'
import { solidityInterfaces } from '../src/plugin.mjs'
import { check, createVerifier } from '../src/verify.mjs'
import { runSeed } from './fuzz.mjs'
import { loadMutant, MUTANTS } from './mutants.mjs'

const solc = createRequire(import.meta.url)('solc')
const fixtures = fileURLToPath(new URL('../fixtures', import.meta.url))
const vault = join(fixtures, 'Vault.sol')

/** @param {Record<string, string>} files */
const virtual = (files) => {
	const all = Object.fromEntries(
		Object.entries(files).map(([name, code]) => [
			`/v/${name}`,
			`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${code}`,
		]),
	)
	const session = createSession({
		readFile: (path) => {
			const code = all[path]
			if (code === undefined) throw new Error(`no file ${path}`)
			return code
		},
	})
	return { all, session }
}
/** Interface of `/v/a.sol`, checked against solc. @param {string} code */
const analyzed = (code) => {
	const { session } = virtual({ 'a.sol': code })
	const result = session.analyze('/v/a.sol')
	const verdict = check(solc, '/v/a.sol', session.sources(result.files), result.artifacts)
	return { result, verdict }
}

test('modules of the fixtures are byte-identical to the repository pipeline', () => {
	const session = createSession()
	const files = readdirSync(fixtures, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.sol'))
	assert.equal(files.length, 3)
	for (const name of files) {
		const file = join(fixtures, name)
		const { artifacts } = compile(solc, file)
		for (const format of FORMATS) {
			const { status, code } = session.generate(file, format)
			assert.equal(status, 'exact')
			assert.equal(code, emit(artifacts, format), `${name} as ${format}`)
		}
	}
})

test('errors and events reached through libraries and free functions are listed, others are not', () => {
	const { artifacts = [] } = createSession().analyze(vault)
	const names = artifacts.find((a) => a.contractName === 'Vault')?.abi.map((item) => item.name)
	for (const name of ['Negative', 'Rounded', 'Converted', 'Locked', 'TooLittle']) assert.ok(names?.includes(name), name)
	for (const name of ['NeverRaised', 'Unused']) assert.ok(!names?.includes(name), name)
})

test('random programs give the interface solc gives', () => {
	let accepted = 0
	for (let seed = 1; seed <= 250; seed++) {
		const { result, verdict } = runSeed(solc, seed)
		if (verdict.status === 'rejected') continue
		accepted++
		assert.equal(result.status, 'exact', `seed ${seed}: ${result.reason}`)
		assert.equal(verdict.status, 'confirmed', `seed ${seed}`)
	}
	assert.ok(accepted >= 240, `only ${accepted} programs were valid`)
})

for (const name of Object.keys(MUTANTS)) {
	test(`the random programs expose a front end with ${name}`, async () => {
		const { createSession: create } = await loadMutant(name)
		let caught = 0
		for (let seed = 1; seed <= 250 && caught === 0; seed++) {
			const { verdict } = runSeed(solc, seed, create)
			if (verdict.status === 'mismatch' || verdict.status === 'reordered') caught = seed
		}
		assert.ok(caught > 0)
	})
}

test('comments become the documentation solc extracts', () => {
	const comments = [
		'/// @notice one\n/// two\n',
		'/// @notice one\n\n/// two\n',
		'/** one\n * two\n\n   three */\n',
		'/**\n ** @notice stars\n */\n',
		'/*** not documentation */\n',
		'//// not documentation\n',
		'/// @dev only for developers\n',
		'/// @custom:tag x\n/// @notice after\n',
		'///no space\n///   three spaces\n',
	]
	for (const comment of comments) {
		const { result, verdict } = analyzed(
			`${comment}contract A { ${comment}function f() external {} ${comment}event E(); }`,
		)
		assert.equal(result.status, 'exact', comment)
		assert.equal(verdict.status, 'confirmed', comment)
	}
})

test('whatever cannot be proven is handed to solc', () => {
	const { session } = virtual({
		'script.s.sol': 'contract A {}',
		'missing.sol': 'import "./nowhere.sol"; contract A {}',
		'empty.sol': 'uint256 constant X = 1;',
		// Both overloads accept the literal by conversion, so only a full type checker knows which runs.
		'ambiguous.sol':
			'error A1(); error B1(); library L { function f(uint256 a, uint8 b) internal pure { a; b; revert A1(); } function f(uint8 a, uint256 b) internal pure { a; b; revert B1(); } } contract A { function g(uint8 x) external pure { L.f(x, x); } }',
	})
	for (const name of ['script.s.sol', 'missing.sol', 'empty.sol', 'ambiguous.sol']) {
		const { status, artifacts, reason } = session.analyze(`/v/${name}`)
		assert.equal(status, 'unsupported', name)
		assert.equal(artifacts, undefined, name)
		assert.ok(reason, name)
	}
	const old = createSession({ readFile: () => 'pragma solidity 0.8.19; contract A {}' })
	assert.equal(old.analyze('/v/a.sol').status, 'unsupported')
})

test('types survive a function body that does not parse', () => {
	const good =
		'error Late(); contract A { function f(uint256 a) external returns (bool) { return a > 1; } function g() external { revert Late(); } }'
	const { all, session } = virtual({ 'a.sol': good })
	const before = session.generate('/v/a.sol', 'dts').code
	const path = '/v/a.sol'
	all[path] = /** @type {string} */ (all[path]).replace('return a > 1;', 'return a > ;')

	// solc and today's pipeline produce no contract at all here.
	assert.equal(check(solc, path, { [path]: { code: all[path], imports: [] } }, undefined).status, 'rejected')
	assert.equal(session.generate(path, 'dts').status, 'unsupported')
	const preview = session.generate(path, 'dts', { provisional: true })
	assert.equal(preview.status, 'provisional')
	assert.equal(preview.code, before)

	// A new function appears even while another body is broken.
	all[path] = all[path].replace('function g()', 'function added(address who) external {} function g()')
	assert.match(session.generate(path, 'dts', { provisional: true }).code ?? '', /function added\(address who\)/)

	// A broken declaration keeps the last good module.
	all[path] = all[path].replace('uint256 a)', 'uint256 a')
	const fallback = session.generate(path, 'dts', { provisional: true })
	assert.equal(fallback.status, 'provisional')
	assert.equal(fallback.code, before)
})

test('an edit re-reads one file', () => {
	const { all, session } = virtual({
		'a.sol': 'import "./b.sol"; contract A is B {}',
		'b.sol': 'contract B { uint256 public x; }',
	})
	session.analyze('/v/a.sol')
	assert.equal(session.stats.parsed, 2)
	session.analyze('/v/a.sol')
	assert.equal(session.stats.parsed, 2)
	all['/v/b.sol'] = `${all['/v/b.sol']}`.replace('uint256 public x', 'uint256 public y')
	const { artifacts } = session.analyze('/v/a.sol')
	assert.equal(session.stats.parsed, 3)
	assert.equal(artifacts?.[0]?.abi[0]?.name, 'y')
})

test('the background compiler confirms good answers and reports bad ones', async () => {
	const session = createSession()
	const { files, artifacts = [] } = session.analyze(vault)
	const verifier = createVerifier('solc')
	try {
		const sources = session.sources(files)
		assert.equal((await verifier.verify(vault, sources, artifacts)).status, 'confirmed')
		const changed = structuredClone(artifacts)
		changed[0]?.abi.pop()
		assert.equal((await verifier.verify(vault, sources, changed)).status, 'mismatch')
		const swapped = structuredClone(artifacts)
		swapped.at(-1)?.abi.reverse()
		assert.equal((await verifier.verify(vault, sources, swapped)).status, 'reordered')
		// The front end does not type-check. solc does, and its diagnostic names the user's file.
		const source = /** @type {import('../src/index.mjs').Source} */ (sources[vault])
		const broken = { ...sources, [vault]: { ...source, code: source.code.replace('return 100;', 'return true;') } }
		const verdict = await verifier.verify(vault, broken, artifacts)
		assert.equal(verdict.status, 'rejected')
		assert.match(verdict.errors[0] ?? '', /Vault\.sol/)
	} finally {
		await verifier.close()
	}
})

test('a Rollup build imports .sol files and fails when the contract does not compile', async () => {
	const { rollup } = await import('rollup')
	/** @param {string} path @param {string} [code] */
	const build = async (path, code) => {
		const readFile = code === undefined ? undefined : () => code
		const bundle = await rollup({
			input: 'entry',
			external: [/contract$/],
			plugins: [
				{
					name: 'entry',
					resolveId: (id) => (id === 'entry' || id === path ? id : null),
					load: (id) => (id === 'entry' ? `export * from ${JSON.stringify(path)}` : null),
				},
				solidityInterfaces({ readFile }),
			],
		})
		const { output } = await bundle.generate({ format: 'esm' })
		await bundle.close()
		return output[0].code
	}
	assert.match(await build(vault), /const Vault = createContract/)
	const wrong = 'pragma solidity ^0.8.20; contract A { function f() external returns (bool) { return 1; } }'
	await assert.rejects(build('/v/a.sol', wrong), /compiler rejected/)
})
