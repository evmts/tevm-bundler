// Decides the experiment on a real FreeBSD machine.
//
//   node build.mjs dist              # on any host with rustc and wasm32-unknown-unknown
//   node freebsd-check.mjs dist      # on FreeBSD, with that directory
//   ORIGINAL_ADDON=<freebsd .node> node freebsd-check.mjs dist    # also compares speed
//
// It installs the platform package beside the repository's own loader, loads it
// by name, and compares a module graph with a digest of the Rust addon's output.
// `--simulate` overrides `process.platform` for a dry run on another OS. A dry
// run says nothing about FreeBSD.
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { release, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { syntheticProject } from './corpus.mjs'

/** SHA-256 of the graph below, from the Rust addon built for Linux at d967a8fc. */
export const EXPECTED = 'f6b892e16888a9ba27b4555e15333391e21893b2fcd956bf6e79ba2adc191e6c'
export const MODULES = 600

/** Hashes a module graph independently of its key order and location. */
export const digest = (graph, root) => {
	const rows = Object.keys(graph)
		.sort()
		.map((key) => [key, graph[key].id, graph[key].code, graph[key].rawCode, ...graph[key].importedIds])
	return createHash('sha256').update(JSON.stringify(rows).replaceAll(root, '<root>')).digest('hex')
}

/** Builds the `node_modules` layout that npm creates, and returns a `require` inside it. */
export const install = (platformPackage) => {
	const root = mkdtempSync(join(tmpdir(), 'port-4359-install-'))
	const main = join(dirname(fileURLToPath(import.meta.url)), '../../packages/resolutions-rs')
	const scope = join(root, 'node_modules/@tevm')
	mkdirSync(join(scope, 'resolutions-rs'), { recursive: true })
	for (const file of ['index.js', 'package.json']) cpSync(join(main, file), join(scope, 'resolutions-rs', file))
	cpSync(platformPackage, join(scope, `resolutions-rs-freebsd-${process.arch}`), { recursive: true })
	return createRequire(join(root, 'project.js'))
}

const median = (values) => values.sort((a, b) => a - b)[values.length >> 1]

const main = async () => {
	const args = process.argv.slice(2)
	const simulated = args.includes('--simulate')
	if (process.platform !== 'freebsd' && !simulated) {
		console.error(`This check decides about FreeBSD, and this is ${process.platform}. Use --simulate for a dry run.`)
		return 2
	}
	if (simulated) Object.defineProperty(process, 'platform', { value: 'freebsd' })
	const dist = resolve(args.find((arg) => !arg.startsWith('--')) ?? 'dist')
	const portable = install(join(dist, `freebsd-${process.arch}`))('@tevm/resolutions-rs')

	const root = mkdtempSync(join(tmpdir(), 'port-4359-graph-'))
	const { file, code } = syntheticProject(root, MODULES, 2000)
	const actual = digest(await portable.moduleFactoryJs(file, code, [], []), root)
	const candidates = { portable }
	if (process.env.ORIGINAL_ADDON) {
		candidates.original = createRequire(import.meta.url)(resolve(process.env.ORIGINAL_ADDON))
	}
	const times = Object.fromEntries(Object.keys(candidates).map((name) => [name, []]))
	for (let round = 0; round < 22; round++) {
		for (const [name, { moduleFactoryJs }] of Object.entries(candidates)) {
			const start = performance.now()
			await moduleFactoryJs(file, code, [], [])
			if (round > 0) times[name].push(performance.now() - start)
		}
	}
	const ms = Object.fromEntries(
		Object.entries(times).map(([name, values]) => [name, Number(median(values).toFixed(2))]),
	)
	const pass = actual === EXPECTED && !(ms.original < ms.portable)
	const host = `${simulated ? 'SIMULATED ' : ''}freebsd ${release()} ${process.arch}`
	console.log(JSON.stringify({ host, node: process.version, correct: actual === EXPECTED, medianMs: ms, pass }))
	return pass ? 0 : 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main()
