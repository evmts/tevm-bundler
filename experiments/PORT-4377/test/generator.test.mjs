// node test/generator.test.mjs      Needs no addon and no packages.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { normalizeAbi } from '../src/abi.mjs'
import { readContracts, readProject } from '../src/contracts.mjs'
import { emitModule } from '../src/emit.mjs'
import { generateProject, generateRuntimeJs } from '../src/node.mjs'
import { outputPath, outputPaths } from '../src/paths.mjs'
import { bytesSource } from '../src/reader.mjs'

const golden = join(dirname(fileURLToPath(import.meta.url)), 'golden')
const read = (name) => readFileSync(join(golden, name), 'utf8').replace(/\r\n/g, '\n')
const contractsJson = read('contracts.json')
const FORMATS = ['mjs', 'ts', 'cjs', 'dts']
const scratch = () => mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'port-4377-test-'))
const encode = (text) => new TextEncoder().encode(text)
const project = (contracts) =>
	JSON.stringify({ id: 'x', output: { sources: { 'A.sol': { ast: { nodes: [1, 'a"b', []] } } }, contracts } })

const run = (source, format, windowBytes) => {
	const pieces = []
	emitModule(source, readContracts(source, windowBytes), { format, includeBytecode: true, windowBytes }, (b) =>
		pieces.push(Buffer.from(b)),
	)
	return Buffer.concat(pieces).toString()
}

test('prints exactly what the original addon printed', () => {
	for (const format of FORMATS) {
		assert.equal(generateRuntimeJs(contractsJson, format, true, '@tevm/contract'), read(`${format}.txt`), format)
	}
})

test('output does not depend on where the read window falls', () => {
	const source = bytesSource(encode(contractsJson))
	for (let size = 16; size < 200; size++) {
		for (const format of FORMATS)
			assert.equal(run(source, format, size), read(`${format}.txt`), `${format}, window ${size}`)
	}
})

test('short reads from the source are not mistaken for the end', () => {
	const inner = bytesSource(encode(contractsJson))
	const source = {
		size: inner.size,
		read: (position, target) => inner.read(position, target.subarray(0, 1 + (position % 7))),
	}
	assert.equal(run(source, 'mjs', 64), read('mjs.txt'))
})

test('every truncation of a project is rejected before anything is written', () => {
	const bytes = encode(project({ 'A.sol': JSON.parse(contractsJson) }))
	const out = join(scratch(), 'out')
	for (let length = 0; length < bytes.length; length++) {
		const source = bytesSource(bytes.subarray(0, length))
		assert.throws(() => generateProject(null, out, { source }), undefined, `length ${length}`)
	}
	assert.equal(existsSync(out), false)
	assert.equal(generateProject(null, out, { source: bytesSource(bytes) }).contracts, 4)
})

test('an invalid ABI is reported and leaves the existing module alone', () => {
	const out = scratch()
	const abi = [{ type: 'error', name: 'E', inputs: [{ name: 'a', type: 'uint256' }] }]
	const source = (value) => bytesSource(encode(project({ 'A.sol': { A: { abi: value } } })))
	generateProject(null, out, { source: source(abi) })
	const before = readFileSync(join(out, 'A.sol.mjs'), 'utf8')
	const bad = [{ type: 'error', name: 'E', inputs: [{ name: 'a', type: 'uint256[' }] }]
	assert.throws(
		() => generateProject(null, out, { source: source(bad) }),
		/contract "A" has an invalid ABI: invalid parameter type "uint256\["/,
	)
	assert.equal(readFileSync(join(out, 'A.sol.mjs'), 'utf8'), before)
	assert.deepEqual(readdirSync(out).sort(), ['A.sol.d.ts', 'A.sol.mjs', 'manifest.json'])
	assert.throws(
		() => generateProject(null, out, { source: source(abi), formats: ['constructor'] }),
		/Invalid module type/,
	)
})

test('positions above 4 GiB are exact on every pointer width', () => {
	// A virtual file: the head, five GiB of string filler, then the contracts.
	const head = encode('{"output":{"sources":{"big.sol":{"ast":"')
	const tail = encode(`"}},"contracts":{"A.sol":${contractsJson}}}}`)
	const fillerBytes = 5 * 2 ** 30
	const filler = new Uint8Array(1 << 20).fill(0x61)
	const tailStart = head.length + fillerBytes
	const size = tailStart + tail.length
	const virtual = (narrow) => ({
		size,
		read(at, target) {
			const position = narrow(at)
			if (position >= size) return 0
			const [part, offset] =
				position < head.length ? [head, position] : position < tailStart ? [filler, 0] : [tail, position - tailStart]
			const left = part === filler ? tailStart - position : part.length - offset
			const chunk = part.subarray(offset, offset + Math.min(target.length, left))
			target.set(chunk)
			return chunk.length
		},
	})
	const source = virtual((at) => at)
	const files = readProject(source, 1 << 20)
	assert.ok(files.get('A.sol').get('Vault').bytecode.start > 2 ** 32)
	const pieces = []
	emitModule(source, files.get('A.sol'), { format: 'mjs', includeBytecode: true }, (b) => pieces.push(Buffer.from(b)))
	assert.equal(Buffer.concat(pieces).toString(), read('mjs.txt'))
	// Control: a source that keeps only 32 bits of the position must not produce the right module.
	const narrow = virtual((at) => at % 2 ** 32)
	assert.throws(() => emitModule(narrow, files.get('A.sol'), { format: 'mjs', includeBytecode: true }, () => {}))
})

test('fixed array lengths do not depend on the pointer width', () => {
	const abi = (length) => [{ type: 'error', name: 'E', inputs: [{ name: 'a', type: `uint256[${length}]` }] }]
	for (const length of ['1', '4294967295', '4294967296', '18446744073709551615']) normalizeAbi(abi(length))
	for (const length of ['0', '18446744073709551616', '-1', '1x']) assert.throws(() => normalizeAbi(abi(length)), length)
})

test('source names cannot leave the output directory or collide on Windows', () => {
	const names = [
		'contracts/A.sol',
		'../../up.sol',
		'/abs/A.sol',
		'C:\\x\\A.sol',
		'C:/x/A.sol',
		'..\\up.sol',
		'a/./b.sol',
		'a//b.sol',
		'aux.sol',
		'x/NUL',
		'x/nul.sol/y.sol',
		'trail./b.sol',
		'Contracts/a.sol',
		'CONTRACTS/A.SOL',
		'a%2Fb.sol',
		'',
		'.',
		'..',
		'q?.sol',
		'e\u0000.sol',
	]
	const root = resolve('out')
	for (const name of names) {
		const path = outputPath(name)
		const target = resolve(root, path)
		assert.ok(target.startsWith(root + sep), `${name} -> ${path}`)
		assert.equal(relative(root, target).split(sep).join('/'), path, 'path has no dot segments')
		assert.doesNotMatch(path, /[<>:"|?*\\]|(?:^|\/)(?:aux|nul|con)(?:\.|\/|$)|[. ](?:\/|$)/i)
	}
	const paths = [...outputPaths(names).values()].map((path) => path.toLowerCase())
	assert.equal(new Set(paths).size, names.length)
	assert.equal(outputPath('contracts/A.sol'), 'contracts/A.sol')
})

test('generated modules load and carry the artifact data', async () => {
	const dir = scratch()
	const contractPackage = join(dir, 'node_modules/@tevm/contract')
	mkdirSync(contractPackage, { recursive: true })
	writeFileSync(
		join(contractPackage, 'package.json'),
		'{"name":"@tevm/contract","type":"module","exports":"./index.js"}',
	)
	writeFileSync(
		join(contractPackage, 'index.js'),
		'export const createContract = (options) => ({ created: options })\n',
	)
	const input = join(dir, 'build-info.json')
	writeFileSync(input, project({ 'src/Vault.sol': JSON.parse(contractsJson), 'src/Empty.sol': {} }))
	const out = join(dir, 'out')
	const { files, contracts } = generateProject(input, out, { includeBytecode: true })
	assert.deepEqual([files, contracts], [1, 4])
	const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
	assert.deepEqual(Object.keys(manifest), ['src/Vault.sol'])
	const module = await import(pathToFileURL(join(out, manifest['src/Vault.sol'].modules.mjs)).href)
	assert.deepEqual(Object.keys(module).sort(), ['Contract', 'Tevm$636c617373', 'Vault', 'artifacts', 'λ'])
	assert.equal(module.Vault.created.bytecode, '0x60806040abcdef')
	assert.equal(module.artifacts.class.bytecode, undefined, 'unlinked bytecode is left out')
	assert.equal(module.artifacts.class.deployedBytecode, '0x')
	assert.deepEqual(readdirSync(join(out, 'src')).sort(), ['Vault.sol.d.ts', 'Vault.sol.mjs'])
})
