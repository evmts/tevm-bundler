/**
 * Time to type-check a project that imports Solidity: `tsc --noEmit`, TypeScript 7.
 *
 *   node bench/build.mjs --modules <node_modules> [--rounds 10] [--contracts 1,20]
 *
 * Every round runs each variant once in rotating order. CPU time covers tsc and its mapper.
 * A run only counts if tsc exits 0, so a variant that yields no types cannot look fast.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createProject, machine, modulesPath, ms, option, root, stats, tsc7Path, wasmPath } from './lib.mjs'

const modules = modulesPath()
const rounds = Number(option('--rounds') ?? 10)
const sizes = (option('--contracts') ?? '1,20').split(',').map(Number)
const tsc = tsc7Path(modules)
const vault = readFileSync(join(root, 'demo/contracts/Vault.sol'), 'utf8')

const files = (count) => {
	const names = Array.from({ length: count }, (_, i) => `Vault${i}`)
	return {
		...Object.fromEntries(
			names.map((name) => [`contracts/${name}.sol`, vault.replace('contract Vault ', `contract ${name} `)]),
		),
		'src/many.ts': names
			.map(
				(name) =>
					`import { ${name} } from '../contracts/${name}.sol'\nexport const use${name} = ${name}.read.totalAssets()\n`,
			)
			.join(''),
	}
}

const run = (project) => {
	const script = `TIMEFORMAT='%R %U %S'; time "$0" -p "$1" --runExternalCode --extendedDiagnostics`
	const result = spawnSync('bash', ['-c', script, tsc, project], { cwd: project, encoding: 'utf8' })
	if (result.status !== 0) throw new Error(`tsc failed in ${project}:\n${result.stdout}${result.stderr}`)
	const [real, user, system] = result.stderr.trim().split('\n').at(-1).split(' ').map(Number)
	const field = (name) => Number(new RegExp(`${name}:\\s+([\\d.]+)s`).exec(result.stdout)?.[1] ?? Number.NaN) * 1000
	return {
		wall: real * 1000,
		cpu: (user + system) * 1000,
		start: field('initialization time'),
		transform: field('transform time'),
		check: field('Check time'),
	}
}

console.log(JSON.stringify(machine()))
let edits = 0
for (const size of sizes) {
	const extra = size > 1 ? files(size - 1) : {}
	const native = createProject(modules, 'solmap', extra)
	const solc = createProject(modules, 'solc', extra)
	const contracts = join(solc, 'contracts')
	const sources = readdirSync(contracts).map((name) => [
		join(contracts, name),
		readFileSync(join(contracts, name), 'utf8'),
	])
	/** Edits every contract, so that no cache entry is valid and each is overwritten in place. */
	const forget = () => {
		edits++
		for (const [file, text] of sources) writeFileSync(file, `${text}// ${edits}\n`)
	}
	const wasm = existsSync(wasmPath()) && createProject(modules, 'wasm', extra)
	const variants = {
		'solmap (no cache)': () => run(native),
		...(wasm ? { 'solmap as WebAssembly (no cache)': () => run(wasm) } : {}),
		'solc, cold cache': () => {
			forget()
			return run(solc)
		},
		'solc, warm cache': () => run(solc),
	}
	const names = Object.keys(variants)
	const samples = Object.fromEntries(names.map((name) => [name, []]))
	for (let round = -1; round < rounds; round++) {
		// The warm run always follows a cold run, which filled the cache.
		const [cold, warm] = names.slice(-2)
		const others = names.slice(0, -2)
		const order = round % 2 ? [...others, cold, warm] : [cold, warm, ...others]
		for (const name of order) {
			const sample = variants[name]()
			if (round >= 0) samples[name].push(sample)
		}
	}
	console.log(
		`\n${size} contract${size > 1 ? 's' : ''}, n=${rounds}\n| Variant | wall median | wall p95 | CPU median | mapper start | transforms, summed | check |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: |`,
	)
	for (const name of names) {
		const of = (key) => stats(samples[name].map((sample) => sample[key]))
		const cells = [
			of('wall').median,
			of('wall').p95,
			of('cpu').median,
			of('start').median,
			of('transform').median,
			of('check').median,
		]
		console.log(`| ${name} | ${cells.map(ms).join(' | ')} |`)
	}
}
