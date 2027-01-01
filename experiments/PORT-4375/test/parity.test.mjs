// tevmc must emit the bytes the original pipeline emits. Bytecode carries a hash of every source
// text and name, so equal bytecode also proves that both hand solc the same input.
import assert from 'node:assert/strict'
import { globSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { load, newDirectory, packages, project, tevmc } from './helpers.mjs'
import { loadOriginal } from './original.mjs'

const original = await loadOriginal(packages, project)
const formats = ['ts', 'mjs', 'cjs', 'dts']

const compare = (files, bytecodes) => {
	const counts = { compared: 0, bothReject: 0, withoutContracts: 0, bytes: 0 }
	for (const bytecode of bytecodes) {
		const mode = ['--bytecode', bytecode ? 'always' : 'never']
		const replies = formats.map((format) => load({ cwd: project, format, ids: files }, mode))
		for (const file of files) {
			formats.forEach((format, i) => {
				const { code, error } = replies[i][file]
				let expected
				try {
					expected = original.generate(file, format, bytecode)
				} catch {
					// The original throws for a file solc refuses, and also for a file with no contracts in it.
					if (error === undefined) {
						assert.match(code, /^\/\/ This file declares no contracts.*\n(export \{\}\n)?$/, `${file}: the original refuses it, tevmc must not invent contracts`)
						counts.withoutContracts++
					} else counts.bothReject++
					return
				}
				assert.equal(error, undefined, file)
				assert.ok(code === expected, `${file} as ${format}, bytecode ${bytecode}: output differs`)
				counts.compared++
				counts.bytes += code.length
			})
		}
	}
	return counts
}

test('fixture contracts: all formats, with and without bytecode', (t) => {
	const files = globSync('src/**/*.sol', { cwd: project }).map((file) => join(project, file))
	assert.equal(files.length, 5)
	const counts = compare(files, [true, false])
	assert.deepEqual([counts.compared, counts.bothReject], [40, 0])
	t.diagnostic(JSON.stringify(counts))
})

test('OpenZeppelin files as entry points', (t) => {
	const every = process.env.PORT_CORPUS === 'full' ? 1 : 12
	const files = globSync('node_modules/@openzeppelin/contracts/**/*.sol', { cwd: project })
		.sort()
		.filter((_, i) => i % every === 0)
		.map((file) => join(project, file))
	const counts = compare(files, [true, false])
	assert.ok(counts.compared >= files.length * 7, JSON.stringify(counts))
	t.diagnostic(JSON.stringify({ files: files.length, ...counts }))
})

test('negative control: the comparison notices a change that only affects source names', () => {
	const file = join(project, 'src/Token.s.sol')
	const expected = original.generate(file, 'mjs', true)
	const moved = load({ cwd: project, ids: [file] }, ['--relocatable'])[file].code
	assert.notEqual(moved, expected)
	assert.equal(moved.length, expected.length)
})

test('fuzz: hostile text around imports is rewritten as the original rewrites it', (t) => {
	const directory = newDirectory('fuzz')
	const odd = "dir/it's é漢🚢.sol"
	mkdirSync(join(directory, 'dir'))
	writeFileSync(join(directory, 'tevm.config.json'), '{}')
	for (const name of ['a.sol', 'dir/b.sol', odd]) writeFileSync(join(directory, name), 'pragma solidity ^0.8.0;\n')
	const seed = Number(process.env.FUZZ_SEED ?? 4375)
	const runs = Number(process.env.FUZZ_RUNS ?? 1500)
	let state = seed
	const random = (n) => {
		state = (Math.imul(state, 1103515245) + 12345) >>> 0
		return Math.floor((state / 2 ** 32) * n)
	}
	const paths = [
		'"./a.sol"', "'./a.sol'", '"./dir/b.sol"', '"\\x2e/a.sol"', '"./a\\u002esol"', '"./a\\\n.sol"',
		'"./dir/../a.sol"', '"./a\\\r\n.sol"', `"./${odd}"`, `'./${odd.replace("'", "\\'")}'`, '".\\x2f\\x61.sol"',
		'"./dir\\\\b.sol"', '"./missing.sol"', '""',
	]
	const noise = [
		'import ', 'import', ' as X', '{A as B} from ', '* as All from ', ';', '\n', '\r\n', '/* ', ' */', '// ', "'", '"',
		'\\', '\\"', 'é', '🚢', '$import ', 'importer ', '/', '*', '{', '}', 'string s = "import \'./a.sol\';";', ' ',
	]
	const counts = { same: 0, bothReject: 0 }
	const file = join(directory, 'case.sol')
	const reference = loadOriginal(packages, directory)
	return reference.then(({ sources }) => {
		for (let run = 0; run < runs; run++) {
			let text = 'pragma solidity ^0.8.0;\n'
			for (let i = random(9); i >= 0; i--) {
				text += random(3) ? `import ${paths[random(paths.length)]};` : ''
				for (let j = random(6); j > 0; j--) text += noise[random(noise.length)]
			}
			writeFileSync(file, text)
			let expected
			try {
				expected = sources(file)
			} catch {
				expected = undefined
			}
			const { status, stdout } = tevmc(['input', file, directory])
			const context = `seed ${seed}, run ${run}: ${JSON.stringify(text)}`
			if (expected === undefined) {
				assert.equal(status, 1, context)
				counts.bothReject++
				continue
			}
			assert.equal(status, 0, context)
			const actual = Object.entries(JSON.parse(stdout).sources).map(([name, { content }]) => [name, content])
			assert.deepEqual(Object.fromEntries(actual), expected, context)
			counts.same++
		}
		assert.ok(counts.same > runs / 5 && counts.bothReject > runs / 50, JSON.stringify(counts))
		t.diagnostic(JSON.stringify(counts))
	})
})
