'use strict'

// Compares every result with the original addon. Set NATIVE_ADDON to a directory that holds
// packages/resolutions-rs/index.js and the .node file built for this machine.
const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const portable = require('../src/index.cjs')
const { project, randomFrom } = require('./support.cjs')

const skip = process.env.NATIVE_ADDON ? false : 'set NATIVE_ADDON to compare with the original addon'
const native = skip ? undefined : require(path.resolve(process.env.NATIVE_ADDON))

const outcome = async (run) => {
	try {
		return { value: await run() }
	} catch (error) {
		return { error }
	}
}
const sorted = (modules) => Object.entries(modules).sort(([a], [b]) => (a < b ? -1 : 1))

test('random projects give the same graph, or fail in both', { skip }, async () => {
	const random = randomFrom(20261225)
	const files = [
		'src/Main.sol',
		'src/A.sol',
		'src/deep/er/B.sol',
		"src/it's a.sol",
		'src/caf\u00e9.sol',
		'lib/one/C.sol',
		'lib/one/v2/D.sol',
		'other/E.sol',
		'node_modules/pkg/F.sol',
		'src/node_modules/pkg/F.sol',
		'node_modules/@org/pkg/sub/G.sol',
		'packages/solo/H.sol',
		'store/linked/I.sol',
	]
	const bare = ['pkg/F.sol', '@org/pkg/sub/G.sol', 'solo/H.sol', 'linked/I.sol', './pkg/F.sol', 'none/X.sol']
	const mapped = [
		'one/C.sol',
		'one//C.sol',
		'one/v2/D.sol',
		'one/x/../C.sol',
		'one/../other/E.sol',
		'one/link.sol',
		'one/out.sol',
		'one/v2/../C.sol',
	]
	const encode = (specifier, quote) =>
		Array.from(Buffer.from(specifier), (byte) => {
			const char = String.fromCharCode(byte)
			if (byte > 0x7e || (byte > 0x40 && random.chance(0.02))) return `\\x${byte.toString(16)}`
			return char === quote || char === '\\' ? `\\${char}` : char
		}).join('')
	let graphs = 0
	let failures = 0
	for (let round = 0; round < 400; round++) {
		const source = (from, i) => {
			const lines = ['// import "./comment.sol";', '/* import "./block.sol"; */', `pragma solidity ^0.8.${i};`]
			for (let n = random.below(4); n > 0; n--) {
				let specifier = random.chance(0.03)
					? './Missing.sol'
					: path.relative(path.dirname(from), random.pick(files.slice(0, 5)))
				if (!specifier.startsWith('.')) specifier = `./${specifier}`
				if (random.chance(0.25)) specifier = random.pick(random.chance(0.6) ? bare.slice(0, 4) : bare)
				if (random.chance(0.2)) specifier = random.pick(random.chance(0.6) ? mapped.slice(0, 4) : mapped)
				const quote = random.pick(['"', "'"])
				const literal = quote + encode(specifier, quote) + quote
				lines.push(
					random.pick([
						`import ${literal};`,
						`import ${literal} as N${n};`,
						`import * as S${n} from ${literal};`,
						`import{X as Y${n}, Z${n}}from/* "x" */${literal};`,
					]),
				)
			}
			lines.push(`contract C${i} { string constant s = "import './string.sol';"; } // important`)
			return lines.join(random.pick(['\n', '\r\n', ' \n\t']))
		}
		const contents = Object.fromEntries(files.map((file, i) => [file, source(file, i)]))
		const root = project({
			...contents,
			'node_modules/linked': '-> ../store/linked',
			'lib/one/link.sol': '-> C.sol',
			'lib/one/out.sol': '-> ../../other/E.sol',
		})
		const remappings = [
			['one/', path.join(root, 'lib/one')],
			['one/v2/', path.join(root, random.pick(['lib/one/v2', 'other']))],
		]
		const input = [
			path.join(root, 'src/Main.sol'),
			contents['src/Main.sol'],
			random.pick([remappings, [...remappings].reverse()]),
			[path.join(root, 'packages')],
		]

		for (const name of ['moduleFactoryJs', 'resolveImportsJs']) {
			const expected = await outcome(() => native[name](...input))
			const actual = await outcome(() => portable[name](...input))
			const label = `round ${round}, ${name}: ${expected.error?.message ?? 'native succeeds'} / ${actual.error?.message ?? 'portable succeeds'}`
			assert.equal(actual.error === undefined, expected.error === undefined, label)
			if (expected.error) failures++
			else if (name === 'resolveImportsJs') assert.deepEqual(actual.value, expected.value, label)
			else {
				graphs += Object.keys(expected.value).length > 2 ? 1 : 0
				assert.deepEqual(sorted(actual.value), sorted(expected.value), label)
			}
		}
	}
	assert.ok(graphs > 100 && failures > 100, `${graphs} graphs, ${failures} failures`)
})

test('the known differences are these', { skip }, async () => {
	const root = project({
		'src/A.sol': '',
		'src/\u00e9.sol': '',
		'node_modules/p/package.json': '{"main":"P.sol"}',
		'node_modules/p/P.sol': '',
	})
	const main = path.join(root, 'src/Main.sol')
	const both = async (code, remappings) => {
		const results = []
		for (const { moduleFactoryJs } of [native, portable]) {
			const { value, error } = await outcome(() => moduleFactoryJs(main, code, remappings))
			results.push(error ? 'fails' : value[main].importedIds.map((id) => path.relative(root, id)).join())
		}
		return results
	}
	// The addon parses whole files, so it rejects a file with an error anywhere in it.
	assert.deepEqual(await both('import "./A.sol"; contract C { function'), ['fails', 'src/A.sol'])
	assert.deepEqual(await both('import "./\u00e9.sol";'), ['fails', 'src/\u00e9.sol'])
	// A remapping can name one file, as in the JavaScript reference.
	assert.deepEqual(await both('import "one.sol";', [['one.sol', path.join(root, 'src/A.sol')]]), ['fails', 'src/A.sol'])
	// The entry point of a package is not looked up in its package.json.
	assert.deepEqual(await both('import "p";'), ['node_modules/p/P.sol', 'fails'])
})
