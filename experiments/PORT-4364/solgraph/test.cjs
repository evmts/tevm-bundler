'use strict'
// Contract tests of the built artifact. Run: node --test test.cjs (also under musl Node)
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { Worker } = require('node:worker_threads')
const { graph, moduleFactory, moduleFactoryJs, resolveImports, resolveImportsJs } = require('./index.js')

const FILE = join(__dirname, 'solgraph.linux-x64.node')

const project = (files) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'solgraph-')))
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true })
		writeFileSync(join(root, name), text)
	}
	return root
}

const sample = () =>
	project({
		'src/A.sol': 'import "./B.sol";\nimport {C} from "@dep/pkg/C.sol";\nimport "lib/D.sol";\ncontract A {}\n',
		'src/B.sol': "import './A.sol'; // é\ncontract B {}\n",
		'src/Alone.sol': 'contract Alone {}\n',
		'node_modules/@dep/pkg/C.sol': 'contract C {}\n',
		'vendor/D.sol': 'contract D {}\n',
	})

test('the file needs no library, no interpreter and no symbol except Node-API', () => {
	const elf = readFileSync(FILE)
	const u64 = (at) => Number(elf.readBigUInt64LE(at))
	const headers = Array.from({ length: elf.readUInt16LE(56) }, (_, i) => {
		const at = u64(32) + i * 56
		return {
			type: elf.readUInt32LE(at),
			flags: elf.readUInt32LE(at + 4),
			offset: u64(at + 8),
			address: u64(at + 16),
			size: u64(at + 32),
		}
	})
	const find = (type) => headers.find((header) => header.type === type)
	const [LOAD, DYNAMIC, INTERP, TLS, GNU_STACK] = [1, 2, 3, 7, 0x6474e551]
	assert.equal(find(INTERP), undefined)
	assert.equal(find(TLS), undefined)
	assert.equal(find(GNU_STACK).flags & 1, 0)
	const offsetOf = (address) => {
		const load = headers.find((h) => h.type === LOAD && address >= h.address && address < h.address + h.size)
		return address - load.address + load.offset
	}
	const tags = new Map()
	for (let at = find(DYNAMIC).offset; u64(at) !== 0; at += 16) tags.set(u64(at), u64(at + 8))
	const [NEEDED, HASH, STRTAB, SYMTAB, GNU_HASH, VERNEED, RELR] = [1, 4, 5, 6, 0x6ffffef5, 0x6ffffffe, 36]
	for (const tag of [NEEDED, VERNEED, RELR]) assert.equal(tags.has(tag), false)
	assert.ok(tags.has(GNU_HASH))
	const symbols = elf.readUInt32LE(offsetOf(tags.get(HASH)) + 4)
	const undefinedNames = []
	for (let i = 1; i < symbols; i++) {
		const at = offsetOf(tags.get(SYMTAB)) + i * 24
		const name = offsetOf(tags.get(STRTAB)) + elf.readUInt32LE(at)
		if (elf.readUInt16LE(at + 6) === 0) undefinedNames.push(elf.toString('latin1', name, elf.indexOf(0, name)))
	}
	assert.ok(undefinedNames.length > 0)
	assert.deepEqual(
		undefinedNames.filter((name) => !name.startsWith('napi_')),
		[],
	)
})

test('moduleFactory and resolveImports keep the shapes of @tevm/resolutions-rs', async () => {
	const root = sample()
	const at = (path) => join(root, path)
	const code = readFileSync(at('src/A.sol'), 'utf8')
	const args = [at('src/A.sol'), code, [['lib/', at('vendor')]], []]
	const modules = moduleFactory(...args)
	assert.deepEqual(
		Object.keys(modules),
		['src/A.sol', 'src/B.sol', 'node_modules/@dep/pkg/C.sol', 'vendor/D.sol'].map(at),
	)
	assert.deepEqual(modules[at('src/A.sol')], {
		id: at('src/A.sol'),
		code: code
			.replace('./B.sol', at('src/B.sol'))
			.replace('@dep/pkg/C.sol', at('node_modules/@dep/pkg/C.sol'))
			.replace('lib/D.sol', at('vendor/D.sol')),
		rawCode: code,
		importedIds: ['src/B.sol', 'node_modules/@dep/pkg/C.sol', 'vendor/D.sol'].map(at),
	})
	assert.match(modules[at('src/B.sol')].rawCode, /é/)
	assert.deepEqual(resolveImports(...args)[2], {
		original: 'lib/D.sol',
		absolute: at('vendor/D.sol'),
		updated: at('vendor/D.sol'),
	})
	assert.deepEqual(await moduleFactoryJs(...args), modules)
	assert.deepEqual(await resolveImportsJs(...args), resolveImports(...args))
})

test('failures carry a code, a path and a reason', async () => {
	const at = join(sample(), 'src/A.sol')
	const fails = (code, expected) => assert.throws(() => moduleFactory(at, code), expected)
	fails('import "./Gone.sol";', { code: 'SOLGRAPH_READ', message: /Gone\.sol: cannot read: no such file/ })
	fails('import "nope/X.sol";', { code: 'SOLGRAPH_UNRESOLVED', message: /cannot resolve "nope\/X\.sol"/ })
	fails('/* import "./B.sol";', { code: 'SOLGRAPH_SYNTAX', message: /byte 0: unterminated comment/ })
	assert.throws(() => moduleFactory(at, 1), { code: 'SOLGRAPH_ARGUMENT' })
	assert.throws(() => graph([join(at, 'nope')]), { code: 'SOLGRAPH_READ' })
	await assert.rejects(moduleFactoryJs(at, 'import "x";'), { code: 'SOLGRAPH_UNRESOLVED' })
})

test('graph and the command agree on affected entries, through symbolic links too', () => {
	const root = sample()
	symlinkSync('vendor', join(root, 'linked'))
	const remap = `lib/=${join(root, 'vendor')}`
	const options = { remappings: { 'lib/': join(root, 'vendor') } }
	const run = (...args) => spawnSync(FILE, args, { cwd: root, encoding: 'utf8' })
	for (const [changed, count] of [
		['vendor/D.sol', 2],
		['linked/D.sol', 2],
		['src/Alone.sol', 1],
		['README.md', 0],
	]) {
		const { affected, errors } = graph([join(root, 'src')], { ...options, changed: [join(root, changed)] })
		assert.equal(affected.length, count, changed)
		assert.deepEqual(errors, [])
		const { status, stdout, stderr } = run('affected', '-r', remap, '-c', changed, 'src')
		assert.deepEqual([status, stderr, stdout], [0, '', affected.map((file) => `${file}\n`).join('')])
	}
	const listed = execFileSync(FILE, ['affected', '-r', remap, '-c', '-', 'src'], {
		cwd: root,
		input: 'x\nsrc/Alone.sol\n',
		encoding: 'utf8',
	})
	assert.equal(listed, `${join(root, 'src/Alone.sol')}\n`)
	const printed = JSON.parse(run('graph', '-r', remap, 'src').stdout)
	const { files, imports } = graph([join(root, 'src')], options)
	assert.deepEqual(printed, Object.fromEntries(files.map((file, i) => [file, imports[i].map((id) => files[id])])))
	const incomplete = run('affected', '-c', 'README.md', 'src')
	assert.equal(incomplete.status, 2)
	assert.match(incomplete.stderr, /A\.sol: cannot resolve "lib\/D\.sol"/)
	assert.equal(incomplete.stdout, ['src/A.sol', 'src/B.sol'].map((file) => `${join(root, file)}\n`).join(''))
	assert.equal(run().status, 1)
	assert.equal(run('graph', '--what', 'x', 'src').status, 1)
})

test('workers can query at the same time', async () => {
	const root = join(sample(), 'src')
	const body = `
		const { parentPort, workerData } = require('node:worker_threads')
		const { graph } = require(workerData.api)
		let last
		for (let i = 0; i < 300; i++) last = graph([workerData.root], { changed: [workerData.root + '/A.sol'] })
		parentPort.postMessage(last)`
	const results = await Promise.all(
		Array.from({ length: 4 }, () => {
			const worker = new Worker(body, { eval: true, workerData: { api: __dirname, root } })
			return new Promise((resolve, reject) => worker.on('message', resolve).on('error', reject))
		}),
	)
	const expected = graph([root], { changed: [join(root, 'A.sol')] })
	for (const result of results) assert.deepEqual(result, expected)
})
