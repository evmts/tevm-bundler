import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { gunzipSync, gzipSync } from 'node:zlib'
import { runSync } from 'effect/Effect'
import { moduleFactory } from '../../../packages/resolutions/src/index.js'
import { createFsHost, createSnapshotHost } from '../src/hosts.js'
import { Linker } from '../src/linker.js'
import { toStandardJson } from '../src/standardJson.js'
import { candidate, configFor, forge, forgePerLibrary, improved, original } from './arms.js'
import { BANK, cases, copyOpenZeppelin, TOKEN, VAULT, writeLargeProject, writeTree } from './fixtures.js'

const work = mkdtempSync(path.join(tmpdir(), 'port-4153-'))
// The original prints failures as well as throwing them.
console.error = () => {}
const log = console.log
const silent = (/** @type {() => any} */ run) => {
	console.log = () => {}
	try {
		return run()
	} finally {
		console.log = log
	}
}

/** Each library built alone by the original pipeline with one explicit mapping. This is what its author ships. */
const sourceOf = { Vault: VAULT, Token: TOKEN, Bank: BANK }
/** @type {Map<string, any>} */
const truths = new Map()
const truth = (/** @type {keyof typeof sourceOf} */ name, /** @type {'oz4' | 'oz5'} */ oz) => {
	const key = `${name}-${oz}`
	if (!truths.has(key)) {
		const root = path.join(work, 'truth', key)
		copyOpenZeppelin(oz, path.join(root, 'dep'))
		writeTree(root, {
			'src/App.sol': sourceOf[name],
			'tevm.config.json': JSON.stringify({ remappings: { '@openzeppelin/contracts/': `${root}/dep/` } }),
		})
		truths.set(key, silent(() => original(root, { foundry: true })).contracts[name])
	}
	return truths.get(key)
}

const quantiles = (/** @type {number[]} */ samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	const at = (/** @type {number} */ q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]?.toFixed(2)
	return `p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms (n=${samples.length})`
}
const time = (/** @type {number} */ runs, /** @type {(i: number) => void} */ run) => {
	/** @type {number[]} */
	const samples = []
	for (let i = -3; i < runs; i++) {
		const start = performance.now()
		run(i)
		if (i >= 0) samples.push(performance.now() - start)
	}
	return samples
}

log('## Correctness: is each library the bytecode its author ships?\n')
const arms = { original, 'forge per library': improved, candidate }
/** @type {Record<string, Record<string, number>>} */
const totals = {}
for (const item of cases) {
	const root = path.join(work, 'cases', item.name.replaceAll(/\W+/g, '-'))
	item.write(root)
	log(`${item.name} (${item.why})`)
	for (const [name, run] of Object.entries(arms)) {
		let verdict
		let detail = ''
		try {
			const { contracts } = silent(() => run(root, item))
			const wrong = Object.entries(item.contracts).filter(
				([contract, oz]) => contracts[contract]?.code !== truth(/** @type {any} */ (contract), oz).code,
			)
			verdict = Object.keys(item.contracts).length === 0 || wrong.length > 0 ? 'SILENTLY WRONG' : 'correct'
			detail = wrong
				.map(([contract, oz]) => {
					const errors = (/** @type {any} */ built) =>
						built.abi.filter((/** @type {any} */ entry) => entry.type === 'error').length
					return `${contract}: ABI has ${errors(contracts[contract])} custom errors, author ships ${errors(truth(/** @type {any} */ (contract), oz))}`
				})
				.join('; ')
		} catch (error) {
			verdict = 'error'
			detail = String(/** @type {Error} */ (error).message)
				.replaceAll(`${root}/`, '')
				.split('\n')
				.slice(0, 2)
				.join(' ')
				.slice(0, 230)
		}
		totals[name] ??= {}
		totals[name][verdict] = (totals[name][verdict] ?? 0) + 1
		log(`  ${name.padEnd(18)} ${verdict.padEnd(15)} ${detail}`)
	}
}
log('\nTotals', JSON.stringify(totals))

log('\n## Latency: resolve the project (no solc)\n')
const entry = 'src/App.sol'
const originalGraph = (/** @type {string} */ root) => {
	const { remappings, libs } = configFor(root, { foundry: true })
	const file = path.join(root, entry)
	const fao = { readFileSync, existsSync: () => true }
	return runSync(moduleFactory(file, readFileSync(file, 'utf8'), remappings, libs, /** @type {any} */ (fao), true))
}
for (const [label, size] of /** @type {const} */ ([
	['small: 5 libraries, 50 files, 50 reached', { libraries: 5, filesPerLibrary: 10, reached: 5 }],
	['wide: 300 libraries, 6000 files, 60 reached', { libraries: 300, filesPerLibrary: 20, reached: 3 }],
	['deep: 100 libraries, 2000 files, 2000 reached', { libraries: 100, filesPerLibrary: 20, reached: 100 }],
])) {
	const root = path.join(work, 'large', label.split(':')[0] ?? '')
	writeLargeProject(root, size)
	const runs = 30
	const count = silent(() => originalGraph(root)).size
	log(label)
	log(`  original, forge + graph     ${quantiles(time(runs, () => silent(() => originalGraph(root))))}`)
	log(`  forge per library, no graph ${quantiles(time(size.libraries > 50 ? 3 : 10, () => forgePerLibrary(root)))}`)
	log(`  candidate, cold             ${quantiles(time(runs, () => new Linker(createFsHost(root)).linkSync([entry])))}`)
	const linker = new Linker(createFsHost(root))
	if (linker.linkSync([entry]).modules.size !== count) throw new Error('arms reached a different number of files')
	const edited = 'lib/lib1/src/F3.sol'
	const samples = time(runs, (i) => {
		appendFileSync(path.join(root, edited), `// ${i}\n`)
		linker.changed(edited)
		if (!linker.linkSync([entry]).modules.get(edited)?.text.endsWith(`// ${i}\n`)) throw new Error('stale')
	})
	log(`  candidate, after an edit    ${quantiles(samples)}`)
	const config = 'remappings.txt'
	const configSamples = time(runs, (i) => {
		writeFileSync(path.join(root, config), `unused${i}/=lib/lib0/src/\n`)
		linker.changed(config)
		linker.linkSync([entry])
	})
	log(`  candidate, config changed   ${quantiles(configSamples)}`)
}

log('\n## Without a checkout: link a remote project (local server, 50 ms RTT, one shared 20 Mbit/s link)\n')
const remoteRoot = path.join(work, 'cases', cases[2]?.name.replaceAll(/\W+/g, '-') ?? '')
/** @type {Record<string, string>} */
const manifest = {}
/** @type {Map<string, Buffer>} */
const blobs = new Map()
/** @type {Record<string, string>} */
const tree = {}
for (const item of readdirSync(remoteRoot, { recursive: true, withFileTypes: true })) {
	if (!item.isFile()) continue
	const file = path.join(item.parentPath, item.name)
	const relative = path.relative(remoteRoot, file)
	const body = readFileSync(file)
	const hash = createHash('sha256').update(body).digest('hex')
	manifest[relative] = hash
	blobs.set(hash, gzipSync(body))
	tree[relative] = body.toString('utf8')
}
const archive = gzipSync(JSON.stringify(tree))
const index = gzipSync(JSON.stringify(manifest))
let linkFree = 0
const traffic = { requests: 0, bytes: 0 }
const server = createServer((request, response) => {
	const key = (request.url ?? '').slice(1)
	const body = key === 'archive' ? archive : key === 'index' ? index : /** @type {Buffer} */ (blobs.get(key))
	traffic.requests++
	traffic.bytes += body.length
	const now = performance.now()
	linkFree = Math.max(now, linkFree) + (body.length * 8) / 20_000
	setTimeout(() => response.end(body), 50 + linkFree - now)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
const get = async (/** @type {string} */ key) =>
	gunzipSync(Buffer.from(await (await fetch(`http://127.0.0.1:${port}/${key}`)).arrayBuffer()))
const local = toStandardJson(new Linker(createFsHost(remoteRoot)).linkSync([entry]))
for (const [label, load] of /** @type {const} */ ([
	[
		'whole archive',
		async () => {
			const files = JSON.parse((await get('archive')).toString())
			const byHash = new Map(Object.entries(manifest).map(([file, hash]) => [hash, files[file]]))
			return new Linker(createSnapshotHost(manifest, async (hash) => Buffer.from(byHash.get(hash)))).link([entry])
		},
	],
	[
		'only what is reached',
		async () => new Linker(createSnapshotHost(JSON.parse((await get('index')).toString()), get)).link([entry]),
	],
])) {
	/** @type {number[]} */
	const samples = []
	for (let i = 0; i < 10; i++) {
		Object.assign(traffic, { requests: 0, bytes: 0 })
		const start = performance.now()
		const project = await load()
		samples.push(performance.now() - start)
		if (JSON.stringify(toStandardJson(project).settings) !== JSON.stringify(local.settings))
			throw new Error('remote differs from local')
	}
	log(
		`  ${label.padEnd(22)} ${traffic.requests} requests, ${(traffic.bytes / 1024).toFixed(1)} KiB, ${quantiles(samples)}`,
	)
}
server.close()
log(`  ${Object.keys(manifest).length} files in the project, ${Object.keys(local.sources).length} reached`)
log(`\nforge ${forge}\nfixtures ${work}`)
