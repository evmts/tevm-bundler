// Latency from "config on disk" to "usable config plus diagnostics" as the project grows.
// Every sample starts with an empty source store and a new file index (the OS page cache is warm).
// Usage: node scale.mjs <work-dir> [--forge path] [--sizes 1000,10000] [--samples 15]
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { evidence, improved, today } from './src/arms.mjs'
import { listSolidity, SourceStore, unresolved } from './src/graph.mjs'

const { values: opts, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		forge: { type: 'string' },
		sizes: { type: 'string', default: '1000,10000,40000' },
		samples: { type: 'string', default: '15' },
	},
})
const samples = Number(opts.samples)
const LIBS = 20
const IMPORTS = 200

/** A project with LIBS libraries, `size` library files, and IMPORTS contracts that import across them. */
const generate = (dir, size) => {
	if (fs.existsSync(path.join(dir, 'done'))) return
	const perLib = Math.ceil(size / LIBS)
	for (let l = 0; l < LIBS; l++) {
		for (let f = 0; f < perLib; f++) {
			// Basenames repeat across libraries, the adverse case for a suffix search.
			const at = path.join(dir, `lib/pkg${String.fromCharCode(97 + l)}-kit/contracts/d${f % 40}/File${f}.sol`)
			fs.mkdirSync(path.dirname(at), { recursive: true })
			fs.writeFileSync(
				at,
				`contract L${l}F${f} { ${'uint256 constant X = 1; '.repeat(1)} }\n${'// padding line\n'.repeat(60)}`,
			)
		}
	}
	fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
	for (let i = 0; i < IMPORTS; i++) {
		const f = (i * 7919) % perLib
		const lib = String.fromCharCode(97 + (i % LIBS))
		fs.writeFileSync(
			path.join(dir, `src/C${i}.sol`),
			`import "@pkg${lib}/kit/d${f % 40}/File${f}.sol";\ncontract C${i} {}\n`,
		)
	}
	fs.writeFileSync(path.join(dir, 'tevm.config.json'), '{}')
	fs.writeFileSync(path.join(dir, 'done'), '')
}
const good = Array.from({ length: LIBS }, (_, l) => String.fromCharCode(97 + l))
	.map((c) => `@pkg${c}/kit/=lib/pkg${c}-kit/contracts/\n`)
	.join('')

console.log('files  state          design        unresolved  p50 ms  p95 ms')
for (const size of opts.sizes.split(',').map(Number)) {
	const dir = path.resolve(positionals[0], `scale-${size}`)
	generate(dir, size)
	process.chdir(dir)
	const entries = listSolidity(path.join(dir, 'src'))
	for (const [state, text] of [
		['healthy', good],
		['no remappings', ''],
	]) {
		fs.writeFileSync('remappings.txt', text)
		for (const [name, run, config] of [
			['today', today, '{}'],
			...(opts.forge ? [['today+forge', today, JSON.stringify({ foundryProject: path.resolve(opts.forge) })]] : []),
			['improved', improved, '{}'],
			['evidence', evidence, '{}'],
		]) {
			fs.writeFileSync('tevm.config.json', config)
			const times = []
			let open
			for (let i = 0; i < samples + 3; i++) {
				const store = new SourceStore()
				const start = performance.now()
				const { graph } = run(dir, entries, store)
				if (i >= 3) times.push(performance.now() - start)
				open = graph ? unresolved(graph, store).length : 'stopped'
			}
			times.sort((a, b) => a - b)
			const at = (q) => times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)].toFixed(1).padStart(7)
			console.log(
				`${String(size).padEnd(6)} ${state.padEnd(14)} ${name.padEnd(13)} ${String(open).padStart(10)} ${at(0.5)} ${at(0.95)}`,
			)
		}
		fs.writeFileSync('tevm.config.json', '{}')
	}
}
