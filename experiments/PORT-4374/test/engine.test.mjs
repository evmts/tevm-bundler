/** node --test test/engine.test.mjs   (after `sh build.sh`; set TEVM_ENGINE to test another build) */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createImporter, resolveSpecifier, withFallback } from '../js/index.mjs'

const at = (name) => fileURLToPath(new URL(name, import.meta.url))
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
/** Selectors of the overloads in the fixtures, from solc's `--hashes`, so the suite needs no keccak library. */
const SELECTORS = JSON.parse(readFileSync(at('fixtures/selectors.json'), 'utf8'))
const selector = (signature) => {
	assert.ok(signature in SELECTORS, `unexpected selector request for ${signature}`)
	return Number.parseInt(SELECTORS[signature], 16)
}
/** An importer over sources held in memory. */
const inMemory = (files, options) =>
	createImporter({
		selector,
		readFile: (file) => {
			if (!(file in files)) throw new Error(`no such file ${file}`)
			return files[file]
		},
		...options,
	})
const abiOf = (source, name = 'C') => {
	const { code } = inMemory({ '/c.sol': source }).generate('/c.sol', 'artifacts')
	return JSON.parse(code)[name].abi.map((item) => `${item.type} ${item.name ?? ''}`.trim())
}
const refusal = (source) => {
	try {
		inMemory({ '/c.sol': source }).generate('/c.sol', 'artifacts')
	} catch (error) {
		return `${error.code} ${error.message}`
	}
	return 'accepted'
}

test('every module format is byte-identical to the original pipeline', () => {
	const importer = createImporter({ selector })
	const digests = JSON.parse(readFileSync(at('golden/sha256.json'), 'utf8'))
	for (const format of ['mjs', 'dts'])
		assert.equal(
			importer.generate(at('fixtures/Market.sol'), format).code,
			readFileSync(at(`golden/Market.${format}.txt`), 'utf8'),
		)
	for (const [format, digest] of Object.entries(digests))
		assert.equal(sha256(importer.generate(at('fixtures/Market.sol'), format).code), digest, format)
})

test('negative control: a one-character source change breaks the golden comparison', () => {
	const file = at('fixtures/Market.sol')
	const digests = JSON.parse(readFileSync(at('golden/sha256.json'), 'utf8'))
	const source = readFileSync(file, 'utf8')
	const changes = [
		['uint256 amount) external payable', 'uint255 amount) external payable'],
		['Opens the market', 'Opens the markets'],
		['revert Closed(opened)', 'revert    ("")'],
		['public pure returns (Price)', 'internal pure returns (Price)'],
	]
	for (const [from, to] of changes) {
		assert.ok(source.includes(from))
		let digest
		try {
			digest = sha256(
				createImporter({ selector: () => 1 }).generate(
					file,
					'mjs',
					undefined,
					new Map([[file, source.replace(from, to)]]),
				).code,
			)
		} catch (error) {
			digest = error.code
		}
		assert.notEqual(digest, digests.mjs, from)
	}
})

test('types survive code that does not compile yet', () => {
	const broken =
		'contract C { function ok(uint a) external returns (bool) { return undefinedThing(a) + ; } uint public total; }'
	assert.deepEqual(abiOf(broken), ['function ok', 'function total'])
})

test('any compiler version is accepted, exact pins included', () => {
	for (const pragma of ['=0.5.16', '0.7.6', '>=0.4.22 <0.9.0', '^0.8.99'])
		assert.deepEqual(abiOf(`pragma solidity ${pragma}; contract C { function f() external {} }`), ['function f'])
})

test('errors and events are listed when code reaches them, and only then', () => {
	const source = (
		body,
	) => `error Near(); error Far(); library L { event Seen(); function go() internal { revert Far(); } }
		contract C { function f() external { ${body} } function unused() private { revert Near(); } }`
	assert.deepEqual(abiOf(source('')), ['function f'])
	assert.deepEqual(abiOf(source('L.go();')), ['error Far', 'function f'])
	assert.deepEqual(abiOf(source('emit L.Seen(); unused();')), ['error Near', 'event Seen', 'function f'])
})

test('doc comments are read the way solc 0.8.39 reads them', () => {
	const cases = JSON.parse(readFileSync(at('fixtures/doc-comments.json'), 'utf8'))
	const source = `contract C {\n${cases.map(([comment], i) => `${comment}\nfunction f${i}() external {}`).join('\n')}\n}`
	const { methods } = JSON.parse(inMemory({ '/c.sol': source }).generate('/c.sol', 'artifacts').code).C.userdoc
	for (const [i, [comment, notice]] of cases.entries())
		assert.equal(methods[`f${i}()`]?.notice ?? null, notice, JSON.stringify(comment))
})

test('syntax errors carry a position', () => {
	assert.equal(refusal('contract C {\n  function f( external {}\n}'), 'TEVM_SYNTAX unbalanced bracket at /c.sol:3:1')
	assert.match(refusal('contract C { /* '), /^TEVM_SYNTAX unterminated comment at \/c\.sol:1:14/)
})

test('it declines instead of guessing', () => {
	assert.match(refusal('contract C is Missing {}'), /^TEVM_DECLINED unknown base contract Missing/)
	assert.match(refusal('contract C { function f(Missing m) external {} }'), /^TEVM_DECLINED/)
	assert.match(refusal('contract A is B {} contract B is A {}'), /^TEVM_DECLINED cyclic inheritance/)
	assert.match(refusal('contract A {} contract B is A {} contract C is B, A {}'), /^TEVM_DECLINED/)
	assert.match(refusal('contract C { struct S { S[] s; } function f(S memory s) external {} }'), /^TEVM_DECLINED/)
	assert.match(refusal('uint constant X = 1;'), /^TEVM_DECLINED no contracts/)
	const overloads = 'contract C { function f() external {} function f(uint a) external {} }'
	assert.throws(() => inMemory({ '/c.sol': overloads }, { selector: undefined }).generate('/c.sol'), {
		code: 'TEVM_DECLINED',
	})
})

test('hostile shapes finish quickly in bounded memory', () => {
	const nested = (n) => '('.repeat(n) + '1' + ')'.repeat(n)
	const chain = Array.from(
		{ length: 40 },
		(_, i) => `interface B${i} is A${i} {} interface D${i} is A${i} {} interface A${i + 1} is B${i}, D${i} {}`,
	).join(' ')
	const structs = Array.from({ length: 40 }, (_, i) => `struct S${i + 1} { S${i} a; S${i} b; }`).join(' ')
	const inputs = {
		'deep parentheses in a body': `contract C { function f() external { return ${nested(200_000)}; } }`,
		'deep mapping': `contract C { ${'mapping(uint => '.repeat(50_000)}uint${')'.repeat(50_000)} public x; }`,
		'deep constant': `contract C { uint constant N = ${nested(50_000)}; function f(uint[N] memory x) external {} }`,
		'diamond of diamonds': `interface A0 { function f() external; } ${chain} contract C is A40 { function f() external override {} }`,
		'exponential struct': `contract C { struct S0 { uint a; } ${structs} function f(S40 memory s) external {} }`,
		'many functions': `contract C { ${Array.from({ length: 20_000 }, (_, i) => `function f${i}() external {}`).join('\n')} }`,
	}
	for (const [name, source] of Object.entries(inputs)) {
		const importer = inMemory({ '/c.sol': source })
		const started = performance.now()
		try {
			importer.generate('/c.sol')
		} catch (error) {
			assert.equal(error.code, 'TEVM_DECLINED', name)
		}
		assert.ok(performance.now() - started < 10_000, `${name} took too long`)
		assert.ok(importer.memory() < 1.2e9, `${name} used ${importer.memory()} bytes`)
	}
})

test('changed files, and only those, are parsed again', () => {
	const files = {
		'/c.sol': 'import "./b.sol"; contract C is B {}',
		'/b.sol': 'contract B { function one() external {} }',
	}
	const importer = inMemory(files)
	assert.match(importer.generate('/c.sol').code, /function one\(\)/)
	files['/b.sol'] = 'contract B { function two() external {} }'
	const { code, files: used } = importer.generate('/c.sol')
	assert.match(code, /function two\(\)/)
	assert.doesNotMatch(code, /function one\(\)/)
	assert.deepEqual(used, ['/c.sol', '/b.sol'])
})

test('a failed load does not poison the next one', () => {
	const files = {
		'/c.sol': 'import "./b.sol"; import "./late.sol"; contract C is B {}',
		'/b.sol': 'import "./a.sol"; contract B is A {}',
		'/a.sol': 'contract A { function f() external {} }',
	}
	const importer = inMemory(files)
	assert.throws(() => importer.generate('/c.sol'), /no such file \/late.sol/)
	assert.match(importer.generate('/b.sol').code, /function f\(\)/)
	files['/late.sol'] = 'contract Late {'
	assert.throws(() => importer.generate('/c.sol'), { code: 'TEVM_SYNTAX' })
	files['/late.sol'] = ''
	assert.match(importer.generate('/c.sol').code, /function f\(\)/)
})

test('importers do not share sources', () => {
	const one = inMemory({ '/c.sol': 'contract C { function one() external {} }' })
	const two = inMemory({ '/c.sol': 'contract C { function two() external {} }' })
	assert.match(one.generate('/c.sol').code, /one\(\)/)
	assert.match(two.generate('/c.sol').code, /two\(\)/)
	assert.match(one.generate('/c.sol').code, /one\(\)/)
})

test('dropped importers give their memory back', { skip: !globalThis.gc && 'needs --expose-gc' }, async () => {
	const source = `contract C { function f() external {} } // ${'x'.repeat(2_000_000)}`
	const settle = async () => {
		for (let i = 0; i < 4; i++) {
			gc()
			await new Promise((resolve) => setTimeout(resolve, 5))
		}
		return process.memoryUsage().rss
	}
	const use = (n) => {
		for (let i = 0; i < n; i++) inMemory({ '/c.sol': source }).generate('/c.sol')
	}
	use(5)
	const before = await settle()
	use(60)
	const grown = (await settle()) - before
	assert.ok(grown < 200e6, `60 dropped importers left ${Math.round(grown / 1e6)} MB`)
})

test('remappings: longest prefix, literal targets, no escapes', () => {
	const maps = { '@a/': '/lib/a/', '@a/deep/': '/other/', '@b': '/lib/b', $1: '/lib/$&' }
	assert.equal(resolveSpecifier('/x.sol', '@a/T.sol', maps), '/lib/a/T.sol')
	assert.equal(resolveSpecifier('/x.sol', '@a/deep/T.sol', maps), '/other/T.sol')
	assert.equal(resolveSpecifier('/x.sol', '@b/T.sol', maps), '/lib/b/T.sol')
	assert.equal(resolveSpecifier('/x.sol', '$1/T.sol', maps), '/lib/$&/T.sol')
	assert.throws(() => resolveSpecifier('/x.sol', '@a/../../etc/T.sol', maps), /escapes remapping/)
	assert.equal(resolveSpecifier('/p/q/x.sol', '../T.sol', maps), '/p/T.sol')
})

test('bytecode, AST and declined files go to the original bundler', async () => {
	const calls = []
	const answer = (method) => () => {
		calls.push(method)
		return { code: 'from solc', modules: {} }
	}
	let created = 0
	const createOriginal = () => {
		created++
		return { resolveEsmModuleSync: answer('resolveEsmModuleSync'), resolveTsModule: answer('resolveTsModule') }
	}
	const files = { '/c.sol': 'contract C {}', '/bad.sol': 'contract C is Missing {}' }
	const bundler = withFallback(inMemory(files), createOriginal, '@tevm/contract')
	assert.match(bundler.resolveEsmModuleSync('/c.sol', '/', false, false).code, /createContract\(_C\)/)
	assert.deepEqual(Object.keys((await bundler.resolveDts('./c.sol', '/', false, false)).modules), ['/c.sol'])
	assert.equal(created, 0)
	assert.equal(bundler.resolveEsmModuleSync('/c.sol', '/', false, true).code, 'from solc')
	assert.equal((await bundler.resolveTsModule('/bad.sol', '/', false, false)).code, 'from solc')
	assert.deepEqual(calls, ['resolveEsmModuleSync', 'resolveTsModule'])
	assert.equal(created, 1)
})
