// A live graph must answer exactly like a fresh reference run after any file system change.
import assert from 'node:assert/strict'
import {
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { allFiles, createProject, randomConfig, randomSource, writeSource } from './project.mjs'
import { experiment, makeRandom, outcome, reference } from './reference.mjs'

const { createGraph } = experiment
const RUNS = Number(process.env['FUZZ_RUNS'] ?? 1500)
const SEED = Number(process.env['FUZZ_SEED'] ?? 4361)
const scratch = (name) => realpathSync(mkdtempSync(path.join(tmpdir(), `solgraph-${name}-`)))
const write = (file, text) => {
	mkdirSync(path.dirname(file), { recursive: true })
	writeFileSync(file, text)
}
const PRAGMA = 'pragma solidity ^0.8.20;\n'

// Linux 6.13 and later give every observed change its own timestamp. Only there may a test trust
// files immediately, which it needs to do to put the cache itself under test.
const hasFineTimestamps = () => {
	const file = `${scratch('clock')}/probe`
	const stamps = Array.from({ length: 200 }, () => {
		writeFileSync(file, 'x')
		return statSync(file, { bigint: true }).ctimeNs
	})
	const steps = stamps.slice(1).map((stamp, i) => Number(stamp - stamps[i]))
	// A tick lasts at least 1 ms, so shorter steps cannot come from the coarse clock.
	return Math.min(...steps) > 0 && Math.min(...steps) < 900_000
}

const neverStale = (settleMs) => {
	const root = scratch('live')
	const random = makeRandom(SEED)
	let graph
	let config
	let correct = 0
	for (let step = 0; step < RUNS; step++) {
		if (step % 60 === 0) {
			const tame = createProject(random, root)
			config = random.chance(0.7) ? tame : randomConfig(random, root)
			graph = createGraph({ ...config, cwd: process.cwd(), settleMs })
		}
		for (let n = random.below(3); n > 0; n--) {
			const file = random.pick(allFiles)
			const target = path.join(root, file)
			const action = random.below(6)
			if (action === 0) rmSync(target, { force: true })
			else if (action === 1 && existsSync(target)) {
				// Same length, same mtime: only ctime can reveal this edit.
				const { atime, mtime, size } = statSync(target)
				if (size > 0) {
					const bytes = readFileSync(target)
					bytes[size - 1] = bytes[size - 1] === 32 ? 10 : 32
					writeFileSync(target, bytes)
					utimesSync(target, atime, mtime)
				}
			} else if (action === 2 && existsSync(target)) {
				const other = path.join(root, random.pick(allFiles))
				mkdirSync(path.dirname(other), { recursive: true })
				renameSync(target, other)
			} else writeSource(random, root, file)
		}
		const entry = path.join(root, random.pick(allFiles))
		const code = existsSync(entry) ? readFileSync(entry, 'utf8') : `${PRAGMA}import "p/A.sol";\n`
		const files = {}
		while (random.chance(0.2)) {
			const file = random.pick(allFiles)
			files[path.join(root, file)] = randomSource(random, file)
		}
		const expected = reference(entry, code, { ...config, files })
		assert.deepEqual(
			outcome(() => graph.modules(entry, code, files)),
			expected,
			`step ${step} ${entry}`,
		)
		if (expected.modules) correct++
	}
	assert.ok(correct > RUNS / 4, `${correct} of ${RUNS} steps produced a graph`)
	console.log(`${correct} graphs, ${RUNS - correct} matching errors`, JSON.stringify(graph.stats()))
}
test(`random edits never leave a stale answer (${RUNS} steps, seed ${SEED})`, () => neverStale(2100))
test('random edits never leave a stale answer while every file is cached', { skip: !hasFineTimestamps() }, () =>
	neverStale(0),
)

test('a same-size edit in the same clock tick is seen', () => {
	const root = scratch('tick')
	const entry = `${root}/A.sol`
	const code = `${PRAGMA}import "./B.sol";\n`
	write(entry, code)
	const graph = createGraph()
	const file = openSync(`${root}/B.sol`, 'w')
	let previous
	let collisions = 0
	for (let i = 0; i < 2000; i++) {
		const body = `${PRAGMA}contract B${String(i).padStart(4, '0')} {}\n`
		writeSync(file, body, 0) // one system call, so that two edits fit in one tick on slow machines too
		assert.equal(graph.modules(entry, code).get(`${root}/B.sol`).rawCode, body)
		const { ctimeNs } = fstatSync(file, { bigint: true })
		if (ctimeNs === previous) collisions++
		previous = ctimeNs
	}
	closeSync(file)
	console.log(`${collisions} of 2000 edits have the timestamp of the edit before`) // 0 means nothing was tested
})

test('a warm graph reads no file again, and one edit reads one file', async () => {
	const root = scratch('warm')
	const code = `${PRAGMA}${Array.from({ length: 50 }, (_, i) => `import "./M${i}.sol";\n`).join('')}`
	write(`${root}/A.sol`, code)
	for (let i = 0; i < 50; i++) write(`${root}/M${i}.sol`, `${PRAGMA}contract M${i} {}\n`)
	await setTimeout(2300) // let the timestamps settle
	const graph = createGraph()
	graph.modules(`${root}/A.sol`, code)
	const { reads } = graph.stats()
	assert.equal(reads, 50)
	graph.modules(`${root}/A.sol`, code)
	assert.equal(graph.stats().reads, reads)
	write(`${root}/M7.sol`, `${PRAGMA}contract Changed {}\n`)
	assert.match(graph.modules(`${root}/A.sol`, code).get(`${root}/M7.sol`).code, /Changed/)
	assert.equal(graph.stats().reads, reads + 1)
})

test('a package that appears closer to its importer replaces the earlier one', async () => {
	const root = scratch('nearer')
	const code = `${PRAGMA}import "p/X.sol";\n`
	write(`${root}/a/b/Main.sol`, code)
	write(`${root}/node_modules/p/X.sol`, `${PRAGMA}contract Far {}\n`)
	write(`${root}/a/b/Mid.sol`, code)
	const entry = `${root}/a/b/Main.sol`
	const main = `${PRAGMA}import "./Mid.sol";\n`
	const graph = createGraph({ settleMs: 0 })
	await setTimeout(50) // let the kernel's coarse clock pass the files' timestamps
	assert.ok(graph.modules(entry, main).has(`${root}/node_modules/p/X.sol`))
	const { reads } = graph.stats()
	graph.modules(entry, main)
	assert.equal(graph.stats().reads, reads, 'the importer must be cached for this test to mean anything')
	write(`${root}/a/node_modules/p/X.sol`, `${PRAGMA}contract Near {}\n`)
	const after = graph.modules(entry, main)
	assert.deepEqual(after.get(`${root}/a/b/Mid.sol`).importedIds, [`${root}/a/node_modules/p/X.sol`])
	assert.deepEqual(
		outcome(() => after),
		reference(entry, main),
	)
})

test('retargeting a symlinked package is seen, and pnpm paths stay as the reference reports them', () => {
	const root = scratch('symlink')
	write(`${root}/store/v1/X.sol`, `${PRAGMA}contract V1 {}\n`)
	write(`${root}/store/v2/X.sol`, `${PRAGMA}contract V2 {}\n`)
	mkdirSync(`${root}/node_modules`)
	symlinkSync(`${root}/store/v1`, `${root}/node_modules/p`)
	const entry = `${root}/A.sol`
	const code = `${PRAGMA}import "p/X.sol";\n`
	write(entry, code)
	const graph = createGraph()
	assert.deepEqual(
		outcome(() => graph.modules(entry, code)),
		reference(entry, code),
	)
	unlinkSync(`${root}/node_modules/p`)
	symlinkSync(`${root}/store/v2`, `${root}/node_modules/p`)
	assert.match(graph.modules(entry, code).get(`${root}/node_modules/p/X.sol`).code, /V2/)
})

test('unsaved buffers apply to one call only', () => {
	const root = scratch('buffer')
	const entry = `${root}/A.sol`
	const code = `${PRAGMA}import "./B.sol";\n`
	write(entry, code)
	write(`${root}/B.sol`, `${PRAGMA}contract Saved {}\n`)
	const graph = createGraph()
	const files = { [`${root}/B.sol`]: `${PRAGMA}contract Unsaved { function half(` }
	assert.match(graph.modules(entry, code, files).get(`${root}/B.sol`).code, /Unsaved/)
	assert.match(graph.modules(entry, code).get(`${root}/B.sol`).code, /Saved/)
})
