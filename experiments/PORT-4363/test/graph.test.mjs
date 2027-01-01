/** Behaviour that a user can observe, one case at a time, on both engines. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { pbkdf2 } from 'node:crypto'
import { cpSync, existsSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { openGraph } from '../src/index.mjs'
import { discard, fixture, PRAGMA, synthesize, tempDir, write } from './project.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const addon = process.env['SOLGRAPH_ADDON'] ?? path.join(here, '../native/solgraph.linux-x64.node')
const native = process.platform === 'linux' && process.arch === 'x64'
const sol = (/** @type {string[]} */ ...imports) =>
	`${PRAGMA}${imports.map((i) => `import "${i}";\n`).join('')}contract K0 {}\n`

for (const engine of /** @type {('native' | 'js')[]} */ (native ? ['native', 'js'] : ['js'])) {
	describe(engine, () => {
		const open = (
			/** @type {string} */ root,
			/** @type {Partial<import('../src/index.mjs').GraphOptions>} */ options = {},
		) => openGraph({ root, entries: ['contracts'], engine, ...options })

		test('one edit names exactly the entries that reach the file', () => {
			const root = write(tempDir(), {
				'contracts/A.sol': sol('./B.sol'),
				'contracts/B.sol': sol('../lib/Shared.sol'),
				'contracts/C.sol': sol('../lib/Other.sol'),
				'lib/Shared.sol': sol(),
				'lib/Other.sol': sol(),
				'lib/Unused.sol': sol(),
			})
			const graph = open(root)
			const all = ['A', 'B', 'C'].map((name) => `${root}/contracts/${name}.sol`)
			assert.deepEqual(graph.update().affected, all)
			assert.deepEqual(graph.update().affected, [])
			write(root, { 'lib/Shared.sol': `${sol()}// changed\n` })
			assert.deepEqual(graph.update().affected, all.slice(0, 2))
			write(root, { 'lib/Unused.sol': `${sol()}// changed\n` })
			assert.deepEqual(graph.update().affected, [])
			write(root, { 'contracts/D.sol': sol('./A.sol') })
			assert.deepEqual(graph.update().affected, [`${root}/contracts/D.sol`])
			discard(`${root}/contracts/D.sol`)
			assert.deepEqual(graph.update().affected, [])
		})

		test('an edit that restores size and mtime is still seen', async () => {
			const root = write(tempDir(), { 'contracts/A.sol': sol() })
			const file = `${root}/contracts/A.sol`
			// A whole second, because utimes cannot put the nanoseconds of the original back.
			utimesSync(file, 1000, 1000)
			const graph = open(root)
			graph.update()
			// Inside the timestamp tick nothing is trusted. After it, an unchanged file is not read again.
			assert.equal(graph.update().snapshot.stats.reads, 1)
			await sleep(120)
			graph.update()
			assert.equal(graph.update().snapshot.stats.reads, 0)
			const { mtimeNs, size } = statSync(file, { bigint: true })
			writeFileSync(file, readFileSync(file, 'utf8').replace('K0', 'K1'))
			utimesSync(file, 1000, 1000)
			const after = statSync(file, { bigint: true })
			assert.deepEqual([after.size, after.mtimeNs], [size, mtimeNs])
			assert.deepEqual(graph.update().affected, [file])
		})

		test('a fresh checkout has the same digests, in another place and with other times', () => {
			const files = {
				'contracts/A.sol': sol('../lib/B.sol', 'kit/K.sol'),
				'lib/B.sol': sol(),
				'node_modules/kit/K.sol': sol(),
			}
			const [here_, there] = [write(tempDir(), files), tempDir()]
			cpSync(here_, there, { recursive: true })
			utimesSync(`${there}/lib/B.sol`, 1, 1)
			const digest = (/** @type {string} */ root) => open(root).refresh().digest(`${root}/contracts/A.sol`)
			assert.match(String(digest(here_)), /^[0-9a-f]{64}$/)
			assert.equal(digest(here_), digest(there))
			write(there, { 'lib/B.sol': `${sol()} ` })
			assert.notEqual(digest(here_), digest(there))
		})

		test('a file that shadows a package changes the digest, although no source changed', () => {
			const root = write(tempDir(), { 'contracts/A.sol': sol('kit/K.sol'), 'node_modules/kit/K.sol': sol() })
			const graph = open(root)
			const [entry] = graph.update().affected
			write(root, { 'contracts/node_modules/kit/K.sol': sol() })
			const { affected, snapshot } = graph.update()
			assert.deepEqual(affected, [entry])
			assert.deepEqual(snapshot.imports(String(entry)), [`${root}/contracts/node_modules/kit/K.sol`])
		})

		test('every broken import is reported once, at its position', () => {
			const root = write(tempDir(), {
				'contracts/A.sol': `${PRAGMA}import "./x1.sol";\n/* é */ import {B} from "./B.sol";\n`,
				'contracts/B.sol': sol('nope/x2.sol', './dir.sol', 'k/../../x3.sol'),
				'contracts/C.sol': `${PRAGMA}import {Q};\r\nimport "";\r\nimport "./ok.sol";`,
				'contracts/ok.sol': sol(),
				'contracts/dir.sol/keep': '',
			})
			const { snapshot, affected } = open(root, { remappings: { 'k/': 'lib/k/' } }).update()
			assert.deepEqual(
				snapshot.problems.map((problem) => problem.message),
				[
					'contracts/A.sol:3:8: cannot read "./x1.sol" at contracts/x1.sol: no such file',
					'contracts/B.sol:3:8: cannot find "nope/x2.sol" in node_modules, remappings, or libs',
					'contracts/B.sol:4:8: cannot read "./dir.sol" at contracts/dir.sol: is a directory',
					'contracts/B.sol:5:8: "k/../../x3.sol" leaves its remapping target',
					'contracts/C.sol:3:1: import statement without a path',
					'contracts/C.sol:4:8: invalid import path ""',
				],
			)
			assert.equal(snapshot.digest(`${root}/contracts/A.sol`), undefined)
			assert.ok(snapshot.digest(`${root}/contracts/ok.sol`))
			assert.deepEqual(
				affected.map((file) => path.basename(file)),
				['A.sol', 'B.sol', 'C.sol', 'ok.sol'],
			)
		})

		test('cycles: members share a closure, have their own digests, and all follow an edit', () => {
			const ring = Object.fromEntries(
				Array.from({ length: 500 }, (_, i) => [
					`contracts/R${i}.sol`,
					sol(`./R${(i + 1) % 500}.sol`, `./R${(i * 7) % 500}.sol`),
				]),
			)
			const root = write(tempDir(), { ...ring, 'contracts/Self.sol': sol('./Self.sol') })
			const graph = open(root)
			const { snapshot } = graph.update()
			assert.equal(snapshot.closure(`${root}/contracts/R3.sol`).length, 500)
			assert.equal(new Set(snapshot.entries.map((entry) => snapshot.digest(entry))).size, 501)
			write(root, { 'contracts/R250.sol': `${ring['contracts/R250.sol']} ` })
			assert.equal(graph.update().affected.length, 500)
		})

		test('a chain of 20,000 imports does not overflow the stack', () => {
			const chain = Object.fromEntries(
				Array.from({ length: 20_000 }, (_, i) => [`chain/${i}.sol`, sol(...(i < 19_999 ? [`./${i + 1}.sol`] : []))]),
			)
			const files = { ...chain, 'contracts/A.sol': sol('../chain/0.sol') }
			const root = fixture('chain-20000', (dir) => write(dir, files))
			const snapshot = open(root).refresh()
			assert.equal(snapshot.stats.files, 20_001)
			assert.ok(snapshot.digest(`${root}/contracts/A.sol`))
		})

		test('strict pnpm layout: a package finds its own dependencies through its real path', () => {
			const store = 'node_modules/.pnpm/kit@1.0.0/node_modules'
			const root = write(tempDir(), {
				'contracts/A.sol': sol('kit/K.sol'),
				[`${store}/kit/K.sol`]: sol('dep/D.sol'),
				[`${store}/dep/D.sol`]: sol(),
				'node_modules/kit': { link: '.pnpm/kit@1.0.0/node_modules/kit' },
			})
			const snapshot = open(root, { semantics: 'resolutions-rs' }).refresh()
			assert.deepEqual(snapshot.problems, [])
			assert.equal(snapshot.closure(`${root}/contracts/A.sol`).length, 3)
			// The TypeScript resolver keeps the link path, so it cannot see the sibling. That limit is mirrored.
			assert.equal(open(root, { semantics: 'resolutions' }).refresh().problems.length, 1)
		})

		test('input that is not a sane project fails closed', () => {
			const root = write(tempDir(), {
				'contracts/A.sol': sol('./loop/B.sol', 'kit/B.sol'),
				'contracts/loop': { link: 'loop' },
				'lib/kit': { link: '../../..' },
			})
			const graph = open(root, { remappings: { 'kit/': 'lib/kit/' }, semantics: 'resolutions-rs' })
			assert.equal(graph.refresh().digest(`${root}/contracts/A.sol`), undefined)
			assert.deepEqual(
				open(root, { entries: ['missing'] })
					.update()
					.snapshot.problems.map((p) => p.message),
				['missing:1:1: cannot read entry: no such file'],
			)
			assert.deepEqual(
				open(root, { entries: ['/dev/null'] })
					.refresh()
					.problems.map((p) => p.errno),
				[22],
			)
			write(root, { 'contracts/A.sol': Buffer.from([0xff, 0xfe, 0x22, 0x5c]) })
			assert.ok(graph.refresh().digest(`${root}/contracts/A.sol`))
		})
	})
}

describe('native engine on this host', { skip: !native }, () => {
	test('needs no library and no glibc version', (t) => {
		const elf = spawnSync('readelf', ['-dVW', addon], { encoding: 'utf8' })
		if (elf.error) return t.skip('readelf is not installed')
		assert.doesNotMatch(elf.stdout, /NEEDED|GLIBC/)
		assert.ok(statSync(addon).size < 64 * 1024)
	})

	test('any number of threads gives the same graph, also while the pool is busy', async () => {
		const root = fixture('3000', (dir) => synthesize(dir, 3000))
		const shape = (/** @type {import('../src/snapshot.mjs').Snapshot} */ s) =>
			s.entries.map((entry, i) => [entry, s.digest(entry), i % 100 ? 0 : s.closure(entry).length])
		const expected = shape(openGraph({ root, engine: 'js' }).refresh())
		assert.equal(expected.length, 3000)
		let workers = 0
		for (let round = 0; round < 24; round++) {
			let finished = 0
			const busy = round % 3 === 0 ? 8 : 0
			for (let i = 0; i < busy; i++) pbkdf2('x', 'y', 20_000, 64, 'sha512', () => finished++)
			const graph = openGraph({ root, engine: 'native', threads: 1 + (round % 8) })
			const snapshot = graph.refresh()
			assert.deepEqual(shape(snapshot), expected)
			assert.deepEqual(shape(graph.refresh()), expected)
			workers = Math.max(workers, snapshot.stats.workers)
			while (finished < busy) await sleep(5)
		}
		assert.ok(workers > 1, 'the parallel path never ran')
	})

	test('handles are independent across worker threads and may be dropped at any time', async () => {
		const root = fixture('400', (dir) => synthesize(dir, 400))
		const expected = openGraph({ root, engine: 'native' }).refresh().stats.files
		const code = `
			const { workerData, parentPort } = require('node:worker_threads')
			import(workerData.module).then(({ openGraph }) => {
				let files = 0
				for (let i = 0; i < 30; i++) files = openGraph({ root: workerData.root, engine: 'native' }).refresh().stats.files
				parentPort.postMessage(files)
			})`
		const module = new URL('../src/index.mjs', import.meta.url).href
		const run = () =>
			new Promise((resolve, reject) => {
				const worker = new Worker(code, { eval: true, workerData: { module, root } })
				worker.once('message', resolve)
				worker.once('error', reject)
			})
		assert.deepEqual(await Promise.all([run(), run(), run(), run()]), [expected, expected, expected, expected])
	})

	test('falls back to JavaScript when the addon cannot load', () => {
		const root = write(tempDir(), { 'contracts/A.sol': sol() })
		const code = `import('${path.join(here, '../src/index.mjs')}').then(({ openGraph }) => {
			const graph = openGraph({ root: '${root}' })
			console.log(graph.kind, graph.update().affected.length, Boolean(graph.fallback))
		})`
		const run = spawnSync(process.execPath, ['-e', code], {
			encoding: 'utf8',
			env: { ...process.env, SOLGRAPH_ADDON: '/missing.node' },
		})
		assert.equal(run.stdout, 'js 1 true\n', run.stderr)
	})
})
assert.ok(!native || existsSync(addon), 'run `node native/build.mjs` first')
