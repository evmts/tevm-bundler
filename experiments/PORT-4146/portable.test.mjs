/** node --import ./experiments/PORT-4146/hooks.mjs --test experiments/PORT-4146/portable.test.mjs */
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createLazySolc, createPortableBundler } from './portableBundler.mjs'
import { createStore } from './store.mjs'
import { createVariant } from './variants.mjs'

const requireSolc = createRequire(new URL('../../packages/base-bundler/package.json', import.meta.url))
const { keccak256 } = createRequire(requireSolc.resolve('solc/package.json'))('js-sha3')
const quiet = { ...console, error: () => {}, warn: () => {}, log: () => {} }

const PRAGMA = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
const counter = (step) => `${PRAGMA}import "./lib/Math.sol";
import {Child} from "./Child.sol";
/// @notice Counts
contract Counter {
	uint256 public count;
	event Bumped(uint256 count);
	function bump() external returns (address) { count = Math.add(count, ${step}); emit Bumped(count); return address(new Child()); }
}
`
const files = {
	'contracts/Counter.s.sol': counter(1),
	'contracts/Child.sol': `${PRAGMA}contract Child { function id() external pure returns (uint256) { return 7; } }\n`,
	'contracts/lib/Math.sol': `${PRAGMA}library Math { function add(uint256 a, uint256 b) public pure returns (uint256) { return a + b; } }\n`,
}
const ENTRY = 'contracts/Counter.s.sol'

const scratch = () => mkdtempSync(path.join(tmpdir(), 'port-4146-'))
const write = (root, contents) => {
	for (const [name, content] of Object.entries(contents)) {
		mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
		writeFileSync(path.join(root, name), content)
	}
	return root
}
const checkout = (contents = files) => write(scratch(), contents)
const make = (variant, root, options) => createVariant(variant, { root, logger: quiet, ...options })
const build = (instance, entry = ENTRY, type = 'mjs', ast = false) => instance.resolveModule(entry, type, ast, true)
/** base-bundler does not await its cache write. */
const settle = async (root, entry = ENTRY) => {
	const metadata = path.join(root, '.tevm', entry, 'metadata.json')
	for (let i = 0; i < 200; i++) {
		if (statSync(metadata, { throwIfNoEntry: false })) return
		await new Promise((resolve) => setTimeout(resolve, 10))
	}
	throw new Error(`no cache entry at ${metadata}`)
}
const bytecodeOf = ({ code }) => /["']?bytecode["']?:\s*["'](0x[0-9a-f_$]+)["']/i.exec(code)[1]
const create2 = (bytecode) => {
	const initCodeHash = keccak256(Buffer.from(bytecode.slice(2), 'hex'))
	return `0x${keccak256(Buffer.from(`ff${'11'.repeat(20)}${'00'.repeat(32)}${initCodeHash}`, 'hex')).slice(24)}`
}

test('one contract has one CREATE2 address in every checkout; today it has one per directory', async () => {
	const address = async (variant) => {
		const roots = [checkout(), checkout()]
		const results = await Promise.all(roots.map((root) => build(make(variant, root), 'contracts/Child.sol')))
		return results.map((result) => create2(bytecodeOf(result)))
	}
	const original = await address('original')
	const candidate = await address('candidate')
	assert.notEqual(original[0], original[1])
	assert.equal(candidate[0], candidate[1])
})

test('without the metadata trailer, output is identical to production for every module type', async () => {
	const settings = { metadata: { appendCBOR: false } }
	const root = checkout({
		...files,
		'contracts/Child.sol': `${PRAGMA}import "./lib/Pure.sol";\ncontract Child { function id() external pure returns (uint256) { return Pure.one(); } }\n`,
		'contracts/lib/Pure.sol': `${PRAGMA}library Pure { function one() internal pure returns (uint256) { return 1; } }\n`,
		'contracts/Counter.s.sol': counter(1)
			.replace('import "./lib/Math.sol";\n', '')
			.replace('Math.add(count, 1)', 'count + 1'),
	})
	for (const type of ['mjs', 'cjs', 'ts', 'dts']) {
		const original = await build(make('original', root, { settings }), ENTRY, type)
		const candidate = await build(make('candidate', root, { settings }), ENTRY, type)
		assert.equal(candidate.code, original.code)
		assert.deepEqual(Object.keys(candidate.modules).sort(), Object.keys(original.modules).sort())
	}
	// Control: the comparison does see a one-token source change.
	const before = await build(make('original', root, { settings }))
	await settle(root)
	writeFileSync(
		path.join(root, 'contracts/lib/Pure.sol'),
		`${PRAGMA}library Pure { function one() internal pure returns (uint256) { return 2; } }\n`,
	)
	assert.notEqual((await build(make('candidate', root, { settings }))).code, before.code)
})

test('a second checkout reuses the first one through a shared store', async () => {
	const storeDir = scratch()
	const first = make('candidate', checkout(), { storeDir })
	const second = make('candidate', checkout(), { storeDir })
	const a = await build(first)
	const b = await build(second)
	assert.equal(first.stats.compiles, 1)
	assert.equal(second.stats.compiles, 0)
	assert.equal(b.code, a.code)
	assert.match(a.code, /__\$[0-9a-f]+\$__/, 'fixture covers an unlinked library')
})

test('switching back to an earlier source does not compile again', async () => {
	for (const [variant, expected] of [
		['original', 3],
		['improved', 3],
		['candidate', 2],
	]) {
		const root = checkout()
		let compiles = 0
		for (const step of [1, 2, 1]) {
			writeFileSync(path.join(root, ENTRY), counter(step))
			const instance = make(variant, root)
			const { code } = await build(instance)
			assert.ok(code.includes('Counter'))
			compiles += instance.stats.compiles
			// Let the baseline's unawaited write finish before the next step.
			await new Promise((resolve) => setTimeout(resolve, 150))
		}
		assert.equal(compiles, expected, variant)
	}
})

test('copying a checkout with its cache: production serves the old checkout, the candidate does not', async () => {
	const serve = async (variant) => {
		const root = checkout()
		const before = await build(make(variant, root))
		if (variant !== 'candidate') await settle(root)
		const copy = scratch()
		cpSync(root, copy, { recursive: true, preserveTimestamps: true })
		writeFileSync(
			path.join(copy, ENTRY),
			counter(1).replace('uint256 public count;', 'uint256 public count; uint256 public added;'),
		)
		return { before, after: await build(make(variant, copy)) }
	}
	const original = await serve('original')
	assert.equal(original.after.code, original.before.code, 'the edit is missing from the baseline output')
	assert.ok(!original.after.code.includes('added'))
	assert.ok((await serve('candidate')).after.code.includes('added'))
})

test('a new file that shadows a library import: production is stale, the candidate is not', async () => {
	const serve = async (variant) => {
		const root = checkout({
			'contracts/Entry.sol': `${PRAGMA}import "dep/Base.sol";\ncontract Entry is Base {}\n`,
			'node_modules/dep/Base.sol': `${PRAGMA}contract Base { function far() external {} }\n`,
		})
		await build(make(variant, root), 'contracts/Entry.sol')
		if (variant !== 'candidate') await settle(root, 'contracts/Entry.sol')
		write(root, { 'contracts/node_modules/dep/Base.sol': `${PRAGMA}contract Base { function near() external {} }\n` })
		return (await build(make(variant, root), 'contracts/Entry.sol')).code
	}
	assert.match(await serve('original'), /far\(\)/)
	assert.match(await serve('candidate'), /near\(\)/)
})

test('the key separates remapping targets, settings, compilers and entries', async () => {
	const root = checkout({
		'contracts/Entry.sol': `${PRAGMA}import "x/Base.sol";\ncontract Entry is Base {}\n`,
		'one/Base.sol': `${PRAGMA}contract Base { function one() external {} }\n`,
		'two/Base.sol': `${PRAGMA}contract Base { function two() external {} }\n`,
	})
	const storeDir = scratch()
	const run = async (target, settings, entry = 'contracts/Entry.sol') => {
		const instance = make('candidate', root, {
			storeDir,
			settings,
			config: { remappings: { 'x/': `${root}/${target}/` } },
		})
		return { ...(await build(instance, entry)), compiles: instance.stats.compiles }
	}
	const one = await run('one')
	const two = await run('two')
	assert.match(one.code, /one\(\)/)
	assert.match(two.code, /two\(\)/)
	assert.equal((await run('one')).compiles, 0)
	assert.equal((await run('one', { optimizer: { enabled: true } })).compiles, 1)
	assert.equal((await run('one', undefined, 'one/Base.sol')).compiles, 1)
	const compiler = { ...createLazySolc(), id: async () => 'another compiler' }
	const store = createStore({ dir: storeDir })
	const config = { remappings: { 'x/': `${root}/one/` }, libs: [] }
	const other = await createPortableBundler({ root, config, store, compiler, logger: quiet }).resolveModule(
		'contracts/Entry.sol',
		'mjs',
		false,
		true,
	)
	assert.notEqual(other.key, one.key)
})

test('damaged blobs and records are recompiled and repaired', async () => {
	const root = checkout()
	const storeDir = scratch()
	const { code } = await build(make('candidate', root, { storeDir }))
	for (const kind of ['cas', 'ac']) {
		for (const damage of [(b) => b.subarray(0, b.length >> 1), (b) => Buffer.from(b).fill(0), () => Buffer.alloc(0)]) {
			for (const name of readdirSync(path.join(storeDir, kind))) {
				const file = path.join(storeDir, kind, name)
				writeFileSync(file, damage(readFileSync(file)))
			}
			const damaged = make('candidate', root, { storeDir })
			assert.equal((await build(damaged)).code, code)
			assert.equal(damaged.stats.compiles, 1)
			const repaired = make('candidate', root, { storeDir })
			assert.equal((await build(repaired)).code, code)
			assert.equal(repaired.stats.compiles, 0)
		}
	}
})

test('a failed compile stores nothing', async () => {
	const storeDir = scratch()
	const root = checkout({ [ENTRY]: `${PRAGMA}contract Counter { uint256 x = "no"; }\n` })
	await assert.rejects(build(make('candidate', root, { storeDir })), /Compilation failed/)
	assert.deepEqual(readdirSync(storeDir), [])
})

const serveStatic = async (dir) => {
	const server = createServer((request, response) => {
		try {
			response.end(readFileSync(path.join(dir, path.normalize(request.url))))
		} catch {
			response.writeHead(404).end()
		}
	})
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
	return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

test('a store on a static host serves other machines, and its absence only costs a compile', async () => {
	const storeDir = scratch()
	const { code } = await build(make('candidate', checkout(), { storeDir }))
	const server = await serveStatic(storeDir)
	const client = make('candidate', checkout(), { upstream: server.url })
	assert.equal((await build(client)).code, code)
	assert.equal(client.stats.compiles, 0)
	server.close()
	const offline = make('candidate', checkout(), { upstream: 'http://127.0.0.1:1' })
	assert.equal((await build(offline)).code, code)
	assert.equal(offline.stats.compiles, 1)
})

test('LIMIT: a lying store is believed unless audited', async () => {
	const root = checkout()
	const dir = scratch()
	const store = createStore({ dir })
	const honest = await build(make('candidate', root, { storeDir: dir }))
	const lie = JSON.stringify({
		Counter: { abi: [], userdoc: {}, evm: { bytecode: { object: '00' }, deployedBytecode: { object: '00' } } },
	})
	const ref = await store.putBlob(lie)
	await store.putAction(honest.key, { contracts: ref, output: ref })
	assert.notEqual((await build(make('candidate', root, { storeDir: dir }))).code, honest.code)
	const audited = createPortableBundler({
		root,
		config: { remappings: {}, libs: [] },
		store,
		compiler: createLazySolc(),
		logger: quiet,
		audit: true,
	})
	await assert.rejects(audited.resolveModule(ENTRY, 'mjs', false, true), /disagrees with solc/)
})

test('ASTs come back with the paths of the checkout that asked', async () => {
	const storeDir = scratch()
	await build(make('candidate', checkout(), { storeDir }), ENTRY, 'dts', true)
	const root = checkout()
	const second = make('candidate', root, { storeDir })
	const { asts } = await build(second, ENTRY, 'dts', true)
	const original = await build(make('original', root), ENTRY, 'dts', true)
	assert.equal(second.stats.compiles, 0)
	assert.deepEqual(Object.keys(asts).sort(), Object.keys(original.asts).sort())
	// `src` offsets count from the rewritten source, whose import strings differ in length.
	const withoutOffsets = (value) =>
		JSON.parse(
			JSON.stringify(value, (key, item) =>
				/^(src|nameLocation|nameLocations|.*Location)$/.test(key) ? undefined : item,
			),
		)
	assert.deepEqual(withoutOffsets(asts), withoutOffsets(original.asts))
})

test('files outside every root still compile, and are reported as not portable', async () => {
	const outside = checkout({ 'Base.sol': `${PRAGMA}contract Base { function out() external {} }\n` })
	const root = checkout({ 'contracts/Entry.sol': `${PRAGMA}import "o/Base.sol";\ncontract Entry is Base {}\n` })
	const config = { remappings: { 'o/': `${outside}/` }, libs: [] }
	const run = (extraRoots) =>
		createPortableBundler({
			root,
			extraRoots,
			config,
			store: createStore({ dir: scratch() }),
			compiler: createLazySolc(),
			logger: quiet,
		}).resolveModule('contracts/Entry.sol', 'mjs')
	const undeclared = await run()
	assert.match(undeclared.code, /out\(\)/)
	assert.equal(undeclared.portable, false)
	assert.equal((await run({ shared: outside })).portable, true)
})
