import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { randomProject } from './random-project.mjs'

const env = process.env
// TEVM_MODGEN may be a command with arguments, to run a foreign binary under an emulator.
const command = (env.TEVM_MODGEN ?? 'target/release/tevm-modgen').split(' ')
if (!env.TEVM_RUNTIME_RS) throw new Error('Set TEVM_RUNTIME_RS to a built tevm_runtime_rs.<platform>.node')
const { generateRuntimeJs } = createRequire(import.meta.url)(path.resolve(env.TEVM_RUNTIME_RS))

const types = ['ts', 'cjs', 'mjs', 'dts']
const extension = { ts: '.ts', cjs: '.cjs', mjs: '.mjs', dts: '.d.ts' }
const scratch = mkdtempSync(path.join(tmpdir(), 'modgen-'))
let runs = 0

const run = (json, { args = ['--types', types.join(',')], out = path.join(scratch, `out-${runs}`) } = {}) => {
	const input = path.join(scratch, 'input.json')
	runs++
	writeFileSync(input, typeof json === 'string' || Buffer.isBuffer(json) ? json : JSON.stringify(json))
	const [file, ...prefix] = command
	const result = spawnSync(file, [...prefix, input, '--out', out, '--stats', ...args], { encoding: 'utf8' })
	const files = existsSync(out) ? readdirSync(out, { recursive: true, withFileTypes: true }) : []
	return {
		status: result.status,
		stderr: result.stderr,
		stats: result.status === 2 || !result.stdout ? undefined : JSON.parse(result.stdout),
		files: files
			.filter((entry) => entry.isFile())
			.map((entry) => path.relative(out, path.join(entry.parentPath, entry.name))),
		read: (name) => readFileSync(path.join(out, name), 'utf8'),
		out,
	}
}
const abi = [{ type: 'function', name: 'f', inputs: [], outputs: [], stateMutability: 'view' }]
const contract = (object = '6001', items = abi) => ({
	abi: items,
	evm: { bytecode: { object }, deployedBytecode: { object } },
})
const today = (module, type, bytecode = true) =>
	generateRuntimeJs(JSON.stringify(module), type, bytecode, '@tevm/contract')

test('is byte-identical to packages/runtime-rs on random projects', () => {
	let compared = 0
	for (let seed = 1; seed <= Number(env.FUZZ_PROJECTS ?? 20); seed++) {
		const project = randomProject(seed, 40)
		const bytecode = seed % 4 !== 0
		const args = ['--types', types.join(','), ...(bytecode ? [] : ['--no-bytecode'])]
		// Alternate layouts, so tokens fall on different sides of the read window.
		// One directory for all seeds: every file but the first is an update of different content.
		const result = run(JSON.stringify(project, null, seed % 3), { args, out: path.join(scratch, 'random') })
		assert.equal(result.status, 0, `seed ${seed}: ${result.stderr}`)
		const { contracts } = project.output ?? project
		for (const [source, module] of Object.entries(contracts)) {
			for (const type of types) {
				const expected = today(module, type, bytecode)
				assert.ok(result.read(source + extension[type]) === expected, `seed ${seed}, ${source}, ${type}`)
				compared++
			}
		}
	}
	assert.ok(compared > 0)
})

test('control: the comparison notices one changed digit', () => {
	const result = run({ contracts: { 'A.sol': { A: contract('6001') } } })
	assert.equal(result.read('A.sol.ts'), today({ A: contract('6001') }, 'ts'))
	assert.notEqual(result.read('A.sol.ts'), today({ A: contract('6002') }, 'ts'))
})

test('writes nothing at all when the input is cut short', () => {
	const json = JSON.stringify(randomProject(7, 3))
	for (let cut = 0; cut < 60; cut++) {
		const result = run(json.slice(0, Math.floor((json.length * cut) / 60)))
		assert.equal(result.status, 1)
		assert.deepEqual(result.files, [], `cut ${cut}`)
	}
})

test('writes nothing at all for malformed JSON, also in fields it ignores', () => {
	const valid = '{"contracts":{"A.sol":{"A":{"abi":[]}}},"sources":IGNORED}'
	assert.equal(run(valid.replace('IGNORED', '[{"a":[-1.5E+3,"\\ud83d\\ude00"]},{},[]]')).status, 0)
	const malformed = [
		...['[1,]', '{"a":1,}', '{"a"}', '{1:2}', '[1 2]', '[}', '{]', '01', '1.', '-', '1e', '.5', 'nul', 'True', "'a'"],
		...['"\u0001"', '"\\x41"', '"\\u12g4"', '', '1}', '"a'],
	]
	for (const text of malformed) assert.throws(() => JSON.parse(valid.replace('IGNORED', () => text)), text)
	// JSON.parse lets these through, but serde_json does not, so today's generator rejects them.
	const unpaired = ['"\\ud800"', '"\\udc00"', '"\\ud800\\u0041"']
	for (const text of [...malformed, ...unpaired]) {
		const result = run(valid.replace('IGNORED', () => text))
		assert.equal(result.status, 1, text)
		assert.deepEqual(result.files, [], text)
	}
	assert.equal(run(`${valid.replace('IGNORED', '1')} x`).status, 1)
	assert.match(run('{"errors":[]}').stderr, /did the compile succeed/)
})

test('keeps every module inside the output directory', () => {
	for (const source of ['../A.sol', 'a/../../A.sol', '/../A.sol', 'a//A.sol', '.', '', 'a\\..\\A.sol']) {
		const result = run({ contracts: { [source]: { A: contract() } } })
		assert.equal(result.status, 1, source)
		assert.deepEqual(result.files, [])
	}
	const modules = Object.fromEntries(
		['/app/src/A.sol', '/lib/A.sol', '/app/__external__/lib/A.sol'].map((source) => [source, { A: contract() }]),
	)
	const args = ['--root', '/app']
	const clash = run({ contracts: { '/app/A.sol': { A: contract() }, 'A.sol': { A: contract() } } }, { args })
	assert.match(clash.stderr, /two sources map to A\.sol/)
	assert.deepEqual(clash.files, [])
	const { files } = run({ contracts: modules }, { args })
	assert.deepEqual(files.sort(), ['___external__/lib/A.sol.ts', '__external__/lib/A.sol.ts', 'src/A.sol.ts'])
})

test('reports a module it cannot generate and still generates the others', () => {
	const storage = [{ ...abi[0], inputs: [{ name: 'self', type: 'Lib.Data storage' }] }]
	const modules = { 'Bad.sol': { Bad: contract('6001', storage) }, 'Good.sol': { Good: contract() } }
	assert.throws(() => today(modules['Bad.sol'], 'ts'))
	const result = run({ contracts: modules })
	assert.equal(result.status, 1)
	assert.match(result.stderr, /Bad\.sol: Bad: "Lib\.Data storage" is not an ABI type/)
	assert.deepEqual(result.files.sort(), types.map((type) => `Good.sol${extension[type]}`).sort())
})

test('rewrites only the files whose content changed', () => {
	const code = '60'.repeat(20_000)
	const project = (object) => ({ contracts: { 'A.sol': { A: contract(object) }, 'B.sol': { B: contract() } } })
	const first = run(project(code))
	assert.deepEqual([first.stats.written, first.stats.unchanged], [8, 0])
	const again = run(project(code), { out: first.out })
	assert.deepEqual([again.stats.written, again.stats.unchanged], [0, 8])
	// Change the end, shorten and lengthen: each has its own path through the updater.
	for (const object of [`${code.slice(2)}61`, code.slice(200), code + code, code]) {
		const inode = statSync(path.join(first.out, 'B.sol.ts')).ino
		const next = run(project(object), { out: first.out })
		assert.deepEqual([next.stats.written, next.stats.unchanged], [4, 4])
		assert.equal(statSync(path.join(first.out, 'B.sol.ts')).ino, inode)
		for (const type of types) assert.equal(next.read(`A.sol${extension[type]}`), today({ A: contract(object) }, type))
	}
	assert.equal(first.files.length, 8)
})

test('uses the same memory for a 1 MB and a 16 MB input', () => {
	const project = (megabytes) => ({
		sources: { 'A.sol': { ast: Array(megabytes * 31).fill('x'.repeat(32 * 1024)) } },
		contracts: { 'A.sol': { A: contract('60'.repeat(megabytes * 16 * 1024)) } },
	})
	const [large, small] = [16, 1].map((megabytes) => run(project(megabytes), { args: ['--types', 'ts'] }))
	assert.deepEqual([large.status, small.status], [0, 0])
	// An emulator's own memory is counted too, so only the difference is checked.
	assert.ok(large.stats.peakKiB - small.stats.peakKiB < 512, `${small.stats.peakKiB} and ${large.stats.peakKiB} KiB`)
})
