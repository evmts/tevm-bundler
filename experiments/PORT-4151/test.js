/** Differential tests with `solc` as the oracle. Run: node --test experiments/PORT-4151/test.js */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { cases, undecided } from './cases.js'
import { compileToday, newEngine, openzeppelin, solc } from './host.js'
import { entry, textAt, typed } from './scenario.js'

const errorsOf = (output) => (output.errors ?? []).filter((e) => e.severity === 'error')
const compileCase = (files) => {
	const sources = Object.fromEntries(Object.entries(files).map(([path, content]) => [path, { content }]))
	const settings = { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } }
	const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })))
	assert.deepEqual(errorsOf(output), [])
	return output.contracts['/a.sol']
}
const asFiles = (c) => (typeof c === 'string' ? { '/a.sol': c } : c)
const engineFor = (files, options) => newEngine({ readFile: (path) => files[path] ?? assert.fail(path), ...options })
const strip = (artifacts) =>
	Object.fromEntries(Object.entries(artifacts).map(([name, { abi, userdoc }]) => [name, { abi, userdoc }]))
const corpus = readdirSync(openzeppelin, { recursive: true })
	.filter((f) => f.endsWith('.sol'))
	.sort()
	.map((f) => `${openzeppelin}/${f}`)
/** Files that only re-export. `@tevm/compiler` rejects them because they hold no contract. */
const hasContract = (path) => /^(?:abstract contract|contract|library|interface) /m.test(readFileSync(path, 'utf8'))

for (const [name, source] of Object.entries(cases)) {
	test(`case: ${name}`, () => {
		const files = asFiles(source)
		const { artifacts, exact, reasons } = engineFor(files).artifacts('/a.sol')
		assert.equal(JSON.stringify(strip(artifacts), null, 1), JSON.stringify(compileCase(files), null, 1))
		assert.ok(exact, reasons.join())
	})
}

for (const [name, source] of Object.entries(undecided)) {
	test(`undecided is reported: ${name}`, () => {
		const files = asFiles(source)
		compileCase(files)
		assert.equal(engineFor(files).artifacts('/a.sol').exact, false)
	})
}

test('OpenZeppelin 5.6.1: identical bytes, and no wrong result is called exact', () => {
	const engine = newEngine()
	const count = { files: 0, contracts: 0, identical: 0, exact: 0, exactButWrong: 0 }
	for (const path of corpus.filter(hasContract)) {
		const today = compileToday(path).artifacts
		const { artifacts, exact } = engine.artifacts(path)
		const identical = JSON.stringify(artifacts) === JSON.stringify(today)
		count.files++
		count.contracts += Object.keys(today).length
		count.identical += Number(identical)
		count.exact += Number(exact)
		if (exact && !identical) count.exactButWrong++
	}
	console.log('corpus', JSON.stringify(count))
	assert.equal(count.exactButWrong, 0)
	assert.equal(count.identical, count.files)
})

test('negative control: without the call graph the same comparison fails', () => {
	const engine = newEngine({ followCalls: false })
	const path = `${openzeppelin}/token/ERC20/utils/SafeERC20.sol`
	const vesting = `${openzeppelin}/finance/VestingWallet.sol`
	assert.equal(JSON.stringify(engine.artifacts(path).artifacts), JSON.stringify(compileToday(path).artifacts))
	assert.notEqual(JSON.stringify(engine.artifacts(vesting).artifacts), JSON.stringify(compileToday(vesting).artifacts))
})

test('mutants: whenever solc accepts one and the engine calls it exact, the bytes agree', () => {
	let seed = Number(process.env.SEED ?? 4151)
	const random = (n) => {
		seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
		return Math.floor((seed / 2 ** 32) * n)
	}
	const rewrites = [
		[/\binternal\b/g, 'public'],
		[/\bexternal\b/g, 'public'],
		[/\bpublic\b/g, 'external'],
		[/\bpublic\b/g, 'internal'],
		[/\buint256\b/g, 'uint128'],
		[/\bview\b/g, ''],
		[/\bmemory\b/g, 'calldata'],
		[/^ {8,}(?!\*)\S.*;$/gm, ''],
		[/^ {8,}(?!\*)\S.*;$/gm, '        {'],
		[/[{}();]/g, ''],
		[/\/\/\/|\*\//g, ''],
	]
	const paths = corpus.filter(hasContract)
	const count = { mutants: 0, accepted: 0, identical: 0, exact: 0, abiChanged: 0 }
	const wrong = []
	while (count.mutants < 600) {
		const path = paths[random(paths.length)]
		const source = readFileSync(path, 'utf8')
		const [pattern, replacement] = rewrites[random(rewrites.length)]
		const hits = [...source.matchAll(pattern)]
		if (hits.length === 0) continue
		const hit = hits[random(hits.length)]
		const mutant = source.slice(0, hit.index) + replacement + source.slice(hit.index + hit[0].length)
		count.mutants++
		const engine = newEngine()
		const before = JSON.stringify(engine.artifacts(path).artifacts)
		engine.setFile(path, mutant)
		const result = engine.artifacts(path)
		let today
		try {
			today = compileToday(path, new Map([[path, mutant]])).artifacts
		} catch {
			continue
		}
		count.accepted++
		const identical = JSON.stringify(result.artifacts) === JSON.stringify(today)
		count.abiChanged += Number(JSON.stringify(today) !== before)
		count.identical += Number(identical)
		count.exact += Number(result.exact)
		if (result.exact && !identical) wrong.push(`${path} @${hit.index} ${hit[0].trim()} -> ${replacement}`)
	}
	console.log('mutants', JSON.stringify(count))
	assert.deepEqual(wrong, [])
	assert.ok(count.accepted > 100 && count.abiChanged > 20)
})

test('incremental results equal results from scratch at every keystroke', () => {
	const warm = newEngine()
	for (let n = 0; n <= typed.length; n++) {
		warm.setFile(entry, textAt(n))
		const result = warm.artifacts(entry)
		const cold = newEngine()
		cold.setFile(entry, textAt(n))
		const fresh = cold.artifacts(entry)
		assert.equal(result.exact, fresh.exact)
		if (result.exact) assert.deepEqual(result.artifacts, fresh.artifacts)
		const names = result.artifacts.MyGovernor.abi.map((x) => x.name)
		for (const name of ['propose', 'castVote', 'proposalThreshold']) assert.ok(names.includes(name), `${name} at ${n}`)
	}
	assert.equal(JSON.stringify(warm.artifacts(entry).artifacts), finalToday())
})
const finalToday = () => JSON.stringify(compileToday(entry, new Map([[entry, textAt(typed.length)]])).artifacts)

test('an edit in a dependency reaches the entry, and a body edit does not', () => {
	const files = { '/a.sol': 'import "/b.sol"; contract C is B {}', '/b.sol': 'contract B { function f() public {} }' }
	const engine = engineFor(files)
	const first = engine.artifacts('/a.sol')
	engine.setFile('/b.sol', 'contract B { function f() public { uint x = 1; x; } }')
	const names = (r) => r.artifacts.C.abi.map((x) => x.name)
	assert.deepEqual(names(engine.artifacts('/a.sol')), names(first))
	engine.setFile('/b.sol', 'contract B { function g(uint q) public {} }')
	assert.deepEqual(names(engine.artifacts('/a.sol')), ['g'])
})

test('a broken declaration keeps its last good version and is not exact', () => {
	const files = { '/a.sol': 'contract C { function f(uint a) external {} function g() external {} }' }
	const engine = engineFor(files)
	const before = engine.artifacts('/a.sol')
	engine.setFile('/a.sol', 'contract C { function f(uint a, ) external {} function g() external {} }')
	const during = engine.artifacts('/a.sol')
	assert.deepEqual(during.artifacts, before.artifacts)
	assert.equal(during.exact, false)
	engine.setFile('/a.sol', 'contract C { function g() external {} }')
	const after = engine.artifacts('/a.sol')
	assert.deepEqual(
		after.artifacts.C.abi.map((x) => x.name),
		['g'],
	)
	assert.ok(after.exact)
})

test('limitation: a body that does not type-check still yields types, so solc must stay the authority', () => {
	const files = { '/a.sol': 'contract C { function f() external { uint x = "text"; x; } }' }
	assert.throws(() => compileCase(files))
	assert.ok(engineFor(files).artifacts('/a.sol').exact)
})

test('hostile input neither throws nor hangs', () => {
	const inputs = [
		'',
		'}'.repeat(20000),
		`contract C { function f() external { ${'g('.repeat(3000)}`,
		`contract C { function f() external { ${'a.b('.repeat(3000)}${')'.repeat(3000)}; } }`,
		`contract C { uint${'[1]'.repeat(2000)} public x; }`,
		'contract C is C { }',
		'contract A is B {} contract B is A { function f() public {} }',
		'import "/a.sol"; import "/missing.sol"; contract C { __proto__ x; uint public __proto__; }',
		'struct S { S s; } contract C { function f(S memory s) external {} S public s; }',
		'struct S { S[] s; } contract C { function f(S memory s) external {} }',
		'/** open contract C {',
		'"unterminated',
	]
	for (const text of inputs) {
		const files = { '/a.sol': text }
		const started = performance.now()
		engineFor(files).artifacts('/a.sol')
		assert.ok(performance.now() - started < 2000, text.slice(0, 40))
	}
})
