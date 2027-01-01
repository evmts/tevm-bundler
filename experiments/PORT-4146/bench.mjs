/**
 * Fresh-process builds of the same project under each design.
 *
 *   node --import ./experiments/PORT-4146/hooks.mjs experiments/PORT-4146/bench.mjs \
 *     --oz <dir of @openzeppelin/contracts 5.x> [--reps 7] [--rtt 40] [--work <dir>]
 *
 * Times are wall time of the whole `node driver.mjs` process, so they include Node start-up and
 * module loading. Variants run in rotating order. Work directories are left for inspection.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, renameSync, statSync, utimesSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { writeBase, writeProject, writeWideProject } from './project.mjs'

const { values: options } = parseArgs({
	options: {
		oz: { type: 'string' },
		reps: { type: 'string', default: '7' },
		rtt: { type: 'string', default: '40' },
		work: { type: 'string', default: tmpdir() },
	},
})
if (!options.oz) throw new Error('--oz <dir of @openzeppelin/contracts> is required')
const REPS = Number(options.reps)
const RTT = Number(options.rtt)
const VARIANTS = ['original', 'improved', 'candidate']
const driver = fileURLToPath(new URL('driver.mjs', import.meta.url))
const work = mkdtempSync(path.join(path.resolve(options.work), 'port-4146-bench-'))

const run = (...args) =>
	new Promise((resolve, reject) => {
		const started = performance.now()
		const child = spawn(process.execPath, [driver, ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
		let stdout = ''
		child.stdout.on('data', (chunk) => {
			stdout += chunk
		})
		child.on('close', (status) => {
			if (status !== 0) return reject(new Error(`driver exited with ${status}`))
			resolve({ ...JSON.parse(stdout), wallMs: performance.now() - started })
		})
	})

const walk = (dir) =>
	readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((item) => item.isFile())
		.map((item) => path.join(item.parentPath, item.name))
const sizeOf = (dir) => walk(dir).reduce((sum, file) => sum + statSync(file).size, 0)

/** What `git clone` or a CI checkout does to a restored cache: same path, same bytes, new mtimes. */
const touchSources = (root) => {
	const now = new Date()
	for (const file of walk(root)) if (file.endsWith('.sol')) utimesSync(file, now, now)
}

const samples = {}
const record = (scenario, variant, result) => {
	const slot = ((samples[scenario] ??= {})[variant] ??= { wall: [], compiles: new Set(), code: [] })
	slot.wall.push(result.wallMs)
	slot.compiles.add(result.compiles)
	slot.code.push(result.code)
	if (result.store) slot.upstreamBytes = result.store.upstreamBytes
}

let served = ''
const server = createServer((request, response) => {
	setTimeout(() => {
		try {
			response.end(readFileSync(path.join(served, path.normalize(request.url))))
		} catch {
			response.writeHead(404).end()
		}
	}, RTT)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const upstream = `http://127.0.0.1:${server.address().port}`

const sizes = {}
for (let rep = 0; rep < REPS; rep++) {
	for (let turn = 0; turn < VARIANTS.length; turn++) {
		const variant = VARIANTS[(rep + turn) % VARIANTS.length]
		let root = path.join(work, `${variant}-${rep}`)
		const step = async (scenario) => record(scenario, variant, await run(variant, root))
		writeProject(root, options.oz)
		await step('1 cold cache')
		await step('2 warm, nothing changed')
		sizes[variant] = sizeOf(path.join(root, variant === 'candidate' ? '.tevm-store' : '.tevm'))
		touchSources(root)
		await step('3 CI checkout, cache restored')
		// The old path must stop existing, or production validates against the old checkout's files.
		renameSync(root, `${root}-moved`)
		root = `${root}-moved`
		await step('4 other directory, cache copied')
		writeBase(root, 50)
		await step('5 shared base edited')
		writeBase(root, 30)
		await step('6 switched back')
		if (variant === 'candidate') {
			served = path.join(root, '.tevm-store')
			const client = path.join(work, `client-${rep}`)
			writeProject(client, options.oz)
			record(`7 new machine, static host, ${RTT} ms RTT`, variant, await run(variant, client, '', upstream))
		}
		const wide = path.join(work, `wide-${variant}-${rep}`)
		writeWideProject(wide, 400)
		record('8 adverse: 400 tiny files, cold', variant, await run(variant, wide))
		record('9 adverse: 400 tiny files, warm', variant, await run(variant, wide))
	}
}
server.close()

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1]
const table = Object.entries(samples).flatMap(([scenario, byVariant]) =>
	VARIANTS.filter((variant) => byVariant[variant]).map((variant) => {
		const { wall, compiles } = byVariant[variant]
		return {
			scenario,
			variant,
			compiles: [...compiles].join('/'),
			medianMs: Math.round(median(wall)),
			minMs: Math.round(Math.min(...wall)),
			maxMs: Math.round(Math.max(...wall)),
		}
	}),
)
console.table(table)

/** Distinct outputs per variant over every run that built the unedited source. */
const distinct = Object.fromEntries(
	VARIANTS.map((variant) => {
		const outputs = new Map()
		for (const [scenario, byVariant] of Object.entries(samples)) {
			if (/^[589]/.test(scenario)) continue
			for (const code of byVariant[variant]?.code ?? []) {
				for (const [entry, hash] of Object.entries(code)) {
					if (!outputs.has(entry)) outputs.set(entry, new Set())
					outputs.get(entry).add(hash)
				}
			}
		}
		const group = (deployable) =>
			Math.max(...[...outputs].filter(([entry]) => entry.endsWith('.s.sol') === deployable).map(([, set]) => set.size))
		return [variant, { abiOnlyModules: group(false), bytecodeModules: group(true) }]
	}),
)
console.log(
	JSON.stringify({
		node: process.version,
		reps: REPS,
		cacheBytes: sizes,
		upstreamBytes: Object.values(samples).find((item) => item.candidate.upstreamBytes)?.candidate.upstreamBytes,
		distinctOutputsForIdenticalSource: distinct,
		table,
	}),
)
