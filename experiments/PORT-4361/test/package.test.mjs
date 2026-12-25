// What the package promises about loading, whichever machine unpacks it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { experiment, outcome, reference } from './reference.mjs'

const { backend, createGraph, moduleFactory, moduleFactoryJs, resolveImports } = experiment
const packageDirectory = fileURLToPath(new URL('..', import.meta.url))
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'solgraph-package-')))
const PRAGMA = 'pragma solidity ^0.8.20;\n'
const entry = `${root}/A.sol`
const code = `${PRAGMA}import {B} from "./B.sol";\nimport "@m/C.sol";\n`
mkdirSync(`${root}/m`)
writeFileSync(entry, code)
writeFileSync(`${root}/B.sol`, `${PRAGMA}contract B {}\n`)
writeFileSync(`${root}/m/C.sol`, `${PRAGMA}contract C {}\n`)
const remappings = { '@m/': `${root}/m/` }

/** Reads the parts of a 64-bit little-endian ELF file that decide where it can load. */
const readElf = (file) => {
	const bytes = readFileSync(file)
	const u64 = (at) => Number(bytes.readBigUInt64LE(at))
	const segments = Array.from({ length: bytes.readUInt16LE(56) }, (_, i) => {
		const at = u64(32) + i * bytes.readUInt16LE(54)
		return {
			type: bytes.readUInt32LE(at),
			offset: u64(at + 8),
			address: u64(at + 16),
			size: u64(at + 32),
			align: u64(at + 48),
		}
	})
	const sections = Array.from({ length: bytes.readUInt16LE(60) }, (_, i) => {
		const at = u64(40) + i * bytes.readUInt16LE(58)
		return {
			type: bytes.readUInt32LE(at + 4),
			offset: u64(at + 24),
			size: u64(at + 32),
			link: bytes.readUInt32LE(at + 40),
		}
	})
	const text = (at) => bytes.toString('latin1', at, bytes.indexOf(0, at))
	const dynamic = segments.find(({ type }) => type === 2)
	const tags = Array.from({ length: dynamic.size / 16 }, (_, i) => u64(dynamic.offset + i * 16))
	const symbols = sections.find(({ type }) => type === 11)
	const names = Array.from({ length: symbols.size / 24 }, (_, i) => symbols.offset + i * 24).slice(1)
	return {
		machine: bytes.readUInt16LE(18),
		loadAlignments: segments.filter(({ type }) => type === 1).map(({ align }) => align),
		hasThreadLocals: segments.some(({ type }) => type === 7),
		needed: tags.filter((tag) => tag === 1).length,
		versioned: tags.some((tag) => tag === 0x6ffffffe),
		imports: names
			.filter((at) => bytes.readUInt16LE(at + 6) === 0)
			.map((at) => text(sections[symbols.link].offset + bytes.readUInt32LE(at))),
	}
}

for (const [arch, machine] of [
	['arm64', 183],
	['x64', 62],
]) {
	const file = path.join(packageDirectory, `solgraph.linux-${arch}.node`)
	test(`the ${arch} core depends on the node executable only`, { skip: !existsSync(file) }, () => {
		const elf = readElf(file)
		assert.equal(elf.machine, machine)
		assert.equal(elf.needed, 0, 'no shared library, so no libc choice and no glibc floor')
		assert.equal(elf.versioned, false, 'no symbol versions')
		assert.equal(elf.hasThreadLocals, false, 'no static TLS to run out of')
		assert.ok(elf.imports.length > 0 && elf.imports.every((name) => name.startsWith('napi_')), elf.imports.join())
		// arm64 kernels come with 4K, 16K and 64K pages. A smaller alignment cannot be mapped on the larger ones.
		if (arch === 'arm64')
			assert.ok(
				elf.loadAlignments.every((align) => align >= 65536),
				elf.loadAlignments.join(),
			)
		assert.ok(readFileSync(file).length < 65536)
	})
}

test('this platform uses the native core', {
	skip: process.platform !== 'linux' || !['arm64', 'x64'].includes(process.arch),
}, () => {
	assert.equal(backend.name, process.env['TEVM_RESOLUTIONS_BACKEND'] === 'js' ? 'javascript' : 'native', backend.reason)
})

test('documented and current names work, with either remapping shape', async () => {
	const expected = [
		{ original: './B.sol', absolute: `${root}/B.sol`, updated: `${root}/B.sol` },
		{ original: '@m/C.sol', absolute: `${root}/m/C.sol`, updated: `${root}/m/C.sol` },
	]
	assert.deepEqual(await resolveImports(entry, code, remappings, []), expected)
	const map = await moduleFactory(entry, code, remappings, [])
	assert.deepEqual(
		outcome(() => map),
		reference(entry, code, { remappings }),
	)
	const record = await moduleFactoryJs(entry, code, Object.entries(remappings), [])
	assert.deepEqual(record, Object.fromEntries(map))
	await assert.rejects(moduleFactory(entry, `${PRAGMA}import "";`, {}, []), { _tag: 'ImportDoesNotExistError' })
})

test('changing a result does not change later results', () => {
	const graph = createGraph({ remappings })
	const first = graph.modules(entry, code)
	first.get(entry).importedIds.length = 0
	first.get(entry).code = 'changed'
	assert.deepEqual(
		outcome(() => graph.modules(entry, code)),
		reference(entry, code, { remappings }),
	)
})

const runCopy = (name, prepare) => {
	const directory = `${root}/${name}`
	for (const file of ['index.js', 'graph.js', `solgraph.linux-${process.arch}.node`]) {
		if (existsSync(path.join(packageDirectory, file))) cpSync(path.join(packageDirectory, file), `${directory}/${file}`)
	}
	symlinkSync(path.join(packageDirectory, 'node_modules'), `${directory}/node_modules`)
	prepare(`${directory}/solgraph.linux-${process.arch}.node`)
	const script = `const g = require(process.argv[1]); const m = g.moduleFactorySync(...JSON.parse(process.argv[2])); console.log(JSON.stringify([g.backend, [...m.values()]]))`
	const emulator = process.env['SOLGRAPH_EXEC_PREFIX']?.split(' ') ?? []
	const command = [
		...emulator,
		process.execPath,
		'-e',
		script,
		`${directory}/index.js`,
		JSON.stringify([entry, code, remappings, []]),
	]
	return JSON.parse(
		execFileSync(command[0], command.slice(1), {
			encoding: 'utf8',
			env: { ...process.env, TEVM_RESOLUTIONS_BACKEND: '' },
		}),
	)
}

test('a missing, truncated or foreign core falls back, says why and gives the same graph', {
	skip: backend.name !== 'native',
}, () => {
	const expected = [...createGraph({ remappings }).modules(entry, code).values()]
	const other = process.arch === 'arm64' ? 'x64' : 'arm64'
	const cases = {
		intact: () => {},
		truncated: (file) => truncateSync(file, 5000),
		foreign: (file) => cpSync(path.join(packageDirectory, `solgraph.linux-${other}.node`), file),
		garbage: (file) => writeFileSync(file, 'not an ELF file'),
	}
	for (const [name, prepare] of Object.entries(cases)) {
		const [used, modules] = runCopy(name, prepare)
		assert.equal(used.name, name === 'intact' ? 'native' : 'javascript', name)
		assert.equal(typeof used.reason, name === 'intact' ? 'undefined' : 'string')
		assert.deepEqual(modules, expected, name)
	}
})

test('a working directory of / keeps the native core in use', { skip: backend.name !== 'native' }, () => {
	const graph = createGraph({ remappings: { '@m/': `${root.slice(1)}/m/` }, cwd: '/' })
	assert.ok(graph.modules(entry, code).has(`${root}/m/C.sol`))
	assert.deepEqual(graph.stats().bails, {})
})

test('worker threads have independent graphs', async () => {
	const script = `
		const { parentPort, workerData: [file, entry, code, remappings] } = require('node:worker_threads')
		const { createGraph, backend } = require(file)
		let last
		for (let i = 0; i < 300; i++) last = createGraph({ remappings }).modules(entry, code)
		parentPort.postMessage([backend.name, [...last.values()]])`
	const workerData = [path.join(packageDirectory, 'index.js'), entry, code, remappings]
	const results = await Promise.all(
		Array.from(
			{ length: 4 },
			() =>
				new Promise((resolve, reject) =>
					new Worker(script, { eval: true, workerData }).on('message', resolve).on('error', reject),
				),
		),
	)
	const expected = [...createGraph({ remappings }).modules(entry, code).values()]
	for (const [name, modules] of results) {
		assert.equal(name, backend.name)
		assert.deepEqual(modules, expected)
	}
})

test('a long editing session stays bounded', { skip: backend.name !== 'native' }, () => {
	const graph = createGraph()
	const body = Array.from({ length: 40 }, (_, i) => `import "./B.sol"; // ${i}\n`).join('')
	for (let i = 0; i < 5000; i++) graph.modules(entry, `${PRAGMA}${body}// ${'x'.repeat(i % 900)}`)
	assert.ok(graph.stats().kib < 1024, `${graph.stats().kib} KiB`)
})
