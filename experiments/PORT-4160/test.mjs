// Original fixtures, written to a temporary directory. Run: node --test test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { improved, today } from './src/arms.mjs'
import { diagnose, samePackage } from './src/evidence.mjs'
import { SourceStore, unresolved, walk } from './src/graph.mjs'
import { loadConfig, productionLoad, runSync } from './src/runtime.mjs'
import { scoreEntry } from './src/score.mjs'
import { readTolerant } from './src/tolerant.mjs'

const project = (files) => {
	const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'port-4160-'))
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
		fs.writeFileSync(path.join(dir, name), text)
	}
	return dir
}
const main = (...imports) => imports.map((i) => `import "${i}";\n`).join('')
const run = (dir, arm = diagnose) => {
	const store = new SourceStore()
	const result = arm(dir, [path.join(dir, 'src/Main.sol')], store)
	return { ...result, store, open: result.graph ? unresolved(result.graph, store).length : undefined }
}
const targets = (dir, { fixes }) => Object.fromEntries(fixes.map((f) => [f.prefix, path.relative(dir, f.target)]))

test('production loses the position of a JSON error that the parser had', () => {
	const dir = project({ 'tevm.config.json': '{\n  "debug": true\n  "remappings": {}\n}\n' })
	const { error, printed } = productionLoad(dir)
	assert.equal(error._tag, 'InvalidJsonConfigError')
	const shown = [error.message, ...printed].join('\n').replace(/timestamp=\S+/g, '')
	assert.doesNotMatch(shown, /comma|offset|line \d|:3:3/i)
	const { diagnostics, config } = readTolerant(dir)
	assert.deepEqual([diagnostics[0].line, diagnostics[0].column], [3, 3])
	assert.equal(config.debug, true)
})

test('a valid config reads the same as in production', () => {
	const dir = project({
		'tevm.config.json': '{ // comment\n "libs": ["lib"], "remappings": {"a/": "lib/a/"}, "cacheDir": "x", }',
		'remappings.txt': 'b/=lib/b/\r\nc/=/abs/c/\n\n',
	})
	const { config, diagnostics } = readTolerant(dir)
	assert.deepEqual(config, runSync(loadConfig(dir)))
	assert.deepEqual(diagnostics, [])
})

test('several faults are all reported in one pass and valid settings survive', () => {
	const dir = project({
		'tevm.config.json': '{"remapings": {"a/": "lib/a/", "b/": 3}, "libs": "lib", "zzz": 1}',
		'remappings.txt': 'oops\nc/=lib/c/\n',
	})
	const { config, diagnostics } = readTolerant(dir)
	assert.equal(diagnostics.length, 5)
	assert.equal(config.remappings['a/'], 'lib/a/')
	assert.equal(config.remappings['c/'], `${dir}/lib/c/`)
	assert.deepEqual(config.libs, ['lib'])
})

test('a missing remapping is recovered from the imports alone, through nested libraries', () => {
	const dir = project({
		'src/Main.sol': main('@acme/tokens/base/Coin.sol'),
		'lib/acme-tokens/contracts/base/Coin.sol': main('mathlib/Math.sol'),
		'lib/acme-tokens/lib/mathlib/src/Math.sol': '',
	})
	const result = run(dir)
	assert.equal(result.open, 0)
	assert.deepEqual(targets(dir, result), {
		'@acme/tokens/': 'lib/acme-tokens/contracts',
		'mathlib/': 'lib/acme-tokens/lib/mathlib/src',
	})
	assert.equal(run(dir, today).open, 1)
})

test('a misspelled target is replaced, a working one is left alone', () => {
	const dir = project({
		'src/Main.sol': main('acme/Coin.sol', 'other/X.sol'),
		'lib/acme/src/Coin.sol': '',
		'lib/other/src/X.sol': '',
		'remappings.txt': 'acme/=lib/acmee/src/\nother/=lib/other/src/\n',
	})
	const result = run(dir)
	assert.equal(result.open, 0)
	assert.deepEqual(targets(dir, result), { 'acme/': 'lib/acme/src' })
})

test('negative control: a library that is not installed is never replaced by a lookalike', () => {
	const dir = project({
		'src/Main.sol': main('@acme/tokens/base/Coin.sol'),
		'lib/zeta/contracts/base/Coin.sol': '',
		'lib/acme-tokens-upgradeable/contracts/base/Coin.sol': '',
	})
	const result = run(dir)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.open, 1)
	assert.equal(result.diagnostics.at(-1).refusal, 'unproven')
})

test('negative control: two different versions are ambiguous, identical copies are not', () => {
	const files = {
		'src/Main.sol': main('acme/Coin.sol'),
		'lib/acme/src/Coin.sol': 'contract A {}',
		'lib/zeta/lib/acme/src/Coin.sol': 'contract A {}',
	}
	const same = project(files)
	assert.deepEqual(targets(same, run(same)), { 'acme/': 'lib/acme/src' })
	const differ = project({
		...files,
		'src/Main.sol': main('acme/Coin.sol', 'zeta/Z.sol'),
		'lib/zeta/src/Z.sol': main('acme/Coin.sol'),
		'lib/zeta/lib/acme/src/Coin.sol': 'contract A { uint x; }',
		'remappings.txt': 'zeta/=lib/zeta/src/\n',
	})
	const result = run(differ)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.diagnostics[0].refusal, 'ambiguous')
})

test('negative control: a copy private to another library is suggested, never applied', () => {
	const files = { 'src/Main.sol': main('acme/Coin.sol'), 'lib/zeta/lib/acme/src/Coin.sol': '' }
	const dir = project(files)
	const result = run(dir)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.diagnostics[0].refusal, 'private')
	assert.match(result.diagnostics[0].message, /acme\/=lib\/zeta\/lib\/acme\/src\/$/)
	// The project may point there deliberately. A typo in that remapping is still repairable.
	const deliberate = project({ ...files, 'remappings.txt': 'acme/=lib/zeta/lib/acmee/src/\n' })
	assert.deepEqual(targets(deliberate, run(deliberate)), { 'acme/': 'lib/zeta/lib/acme/src' })
})

test('negative control: a nearer copy does not settle which of two versions was meant', () => {
	const dir = project({
		'src/Main.sol': main('acme/Coin.sol'),
		'lib/acme/src/Coin.sol': 'contract A {}',
		'lib/zeta/lib/acme/src/Coin.sol': 'contract A { uint x; }',
	})
	const result = run(dir)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.diagnostics[0].refusal, 'ambiguous')
})

test('negative control: a prefix that names a folder is not mapped to a different folder', () => {
	const dir = project({
		'src/Main.sol': main('acme/contracts/utils/Guard.sol'),
		'lib/acme/contracts/security/Guard.sol': '',
	})
	const result = run(dir)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.open, 1)
})

test('a missing file in a correctly mapped library is reported, not remapped', () => {
	const dir = project({
		'src/Main.sol': main('acme/Coin.sol', 'acme/Gone.sol'),
		'lib/acme/src/Coin.sol': '',
		'lib/zeta/lib/acme/src/Gone.sol': '',
		'remappings.txt': 'acme/=lib/acme/src/\n',
	})
	const result = run(dir)
	assert.deepEqual(result.fixes, [])
	assert.equal(result.open, 1)
})

test('root paths resolve for the project but not when a library shares them', () => {
	const own = project({ 'src/Main.sol': main('src/Other.sol'), 'src/Other.sol': '' })
	assert.equal(run(own).open, 0)
	const shared = project({
		'src/Main.sol': main('acme/A.sol'),
		'src/Other.sol': '',
		'lib/acme/src/A.sol': main('src/Other.sol'),
		'lib/acme/src/Other.sol': 'contract Real {}',
	})
	assert.equal(run(shared).open, 1)
})

test('package identity', () => {
	assert.ok(samePackage('@openzeppelin/contracts', 'openzeppelin-contracts'))
	assert.ok(samePackage('@openzeppelin/contracts-upgradeable', 'openzeppelin-contracts-upgradeable'))
	assert.ok(!samePackage('@openzeppelin/contracts', 'openzeppelin-contracts-upgradeable'))
	assert.ok(!samePackage('@openzeppelin/contracts-upgradeable', 'openzeppelin-contracts'))
	assert.ok(!samePackage('@uniswap/v3-core', '@uniswap/v4-core'))
	assert.ok(!samePackage('@acme/tokens', 'zeta-tokens'))
	assert.ok(samePackage('@acme/tokens', '@acme/tokens'))
	assert.ok(!samePackage('src', 'src'))
})

test('the scorer rejects different source and inconsistent copies', () => {
	const dir = project({
		'src/Main.sol': main('./a/T.sol', './b/T.sol'),
		'src/a/T.sol': 'contract T {}',
		'src/b/T.sol': 'contract T {}',
		'src/c/T.sol': 'contract T { uint x; }',
	})
	const entry = path.join(dir, 'src/Main.sol')
	const store = new SourceStore()
	const truth = walk([entry], { remappings: {}, libs: [] }, store)
	const point = (first, second) =>
		new Map([
			...truth,
			[
				entry,
				[
					{ spec: '', to: first },
					{ spec: '', to: second },
				],
			],
		])
	const at = (n) => (n ? path.join(dir, `src/${n}/T.sol`) : undefined)
	for (const n of ['a', 'b', 'c']) store.get(at(n))
	assert.equal(scoreEntry(entry, truth, truth, store), 'green')
	assert.equal(scoreEntry(entry, point(at('c'), at('b')), truth, store), 'wrong')
	assert.equal(scoreEntry(entry, point(undefined, at('b')), truth, store), 'red')
	assert.equal(scoreEntry(entry, undefined, truth, store), 'red')
	const twice = new Map([
		...truth,
		[
			entry,
			[
				{ spec: '', to: at('a') },
				{ spec: '', to: at('a') },
			],
		],
	])
	const split = new Map([
		...truth,
		[
			entry,
			[
				{ spec: '', to: at('a') },
				{ spec: '', to: at('b') },
			],
		],
	])
	assert.equal(scoreEntry(entry, split, twice, store), 'wrong')
})

test('the improved current stack keeps going but cannot place an unconventional prefix', () => {
	const dir = project({
		'src/Main.sol': main('@acme/tokens/Coin.sol', 'zeta/Z.sol'),
		'lib/acme-tokens/contracts/Coin.sol': '',
		'lib/zeta/src/Z.sol': '',
	})
	assert.equal(run(dir, improved).open, 1)
	assert.equal(run(dir).open, 0)
})
