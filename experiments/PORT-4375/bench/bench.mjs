// Original, best improvement on the current stack, and tevmc, on the same project.
// Arms are interleaved and their order rotates every round. Every output is compared byte for byte
// before a number is reported. States: `cold` every source changed since the last build, `warm` nothing
// changed, `checkout` equal contents with new file times, as after a CI checkout. usage: node bench/bench.mjs [--rounds N] [--scale N] [--memory]
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { bundlePipeline } from './improved-plugin.mjs'
import { load } from '../test/helpers.mjs'

const { values } = parseArgs({
	options: {
		rounds: { type: 'string', default: '7' },
		scale: { type: 'string', default: '0' },
		memory: { type: 'boolean', default: false },
		tasks: { type: 'string', default: 'bundle,gen' },
	},
})
const rounds = Number(values.rounds)
const { PORT_PROJECT, PORT_PACKAGES, PORT_SCRATCH, TEVMC } = process.env
const root = mkdtempSync(join(PORT_SCRATCH, 'bench-'))
const arm = fileURLToPath(new URL('./arm.mjs', import.meta.url))
const pipeline = join(root, 'pipeline.mjs')
await bundlePipeline(createRequire(`${PORT_PROJECT}/package.json`)('esbuild'), PORT_PACKAGES, pipeline)

/** N extra contracts with different OpenZeppelin bases, so their import graphs overlap in part. */
const grow = (directory, count) => {
	const bases = [
		['token/ERC20/ERC20.sol', 'ERC20', 'ERC20("Lot", "LOT")'],
		['token/ERC721/ERC721.sol', 'ERC721', 'ERC721("Lot", "LOT")'],
		['access/AccessControl.sol', 'AccessControl', ''],
		['token/ERC1155/ERC1155.sol', 'ERC1155', 'ERC1155("ipfs://lot")'],
		['utils/Pausable.sol', 'Pausable', ''],
		['governance/TimelockController.sol', 'TimelockController', 'TimelockController(1, new address[](0), new address[](0), msg.sender)'],
	]
	let app = readFileSync(join(directory, 'app/main.mjs'), 'utf8')
	for (let i = 0; i < count; i++) {
		const [path, base, call] = bases[i % bases.length]
		writeFileSync(
			join(directory, `src/Lot${i}.s.sol`),
			`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\nimport {${base}} from "@openzeppelin/contracts/${path}";\n` +
				`contract Lot${i} is ${base} {\n\tuint256 public immutable lot = ${i};\n\tconstructor() ${call} {}\n}\n`,
		)
		app = `import { Lot${i} } from '../src/Lot${i}.s.sol'\n${app}\nif (Lot${i}.bytecode.length < 99) throw new Error('Lot${i}')\n`
	}
	writeFileSync(join(directory, 'app/main.mjs'), app)
}

/** One project per task. Rounds reuse it, so a run leaves megabytes behind and not gigabytes. */
const createProject = (task) => {
	const directory = join(root, task)
	mkdirSync(join(directory, 'floor'), { recursive: true })
	for (const name of ['app', 'src', 'lib', 'package.json', 'remappings.txt', 'tsconfig.json']) {
		cpSync(join(PORT_PROJECT, name), join(directory, name), { recursive: true, filter: (s) => !/\.sol\.\w+$/.test(s) })
	}
	symlinkSync(join(PORT_PROJECT, 'node_modules'), join(directory, 'node_modules'))
	grow(directory, Number(values.scale))
	const texts = globSync('{src,lib}/**/*.sol', { cwd: directory }).map((file) => {
		const path = join(directory, file)
		return [path, readFileSync(path, 'utf8')]
	})
	let edits = 0
	/** Changes every project source, so no arm can reuse what it cached. Bytecode hashes this text. */
	const edit = () => {
		edits++
		for (const [path, text] of texts) writeFileSync(path, `${text}// edit ${edits}\n`)
	}
	return { directory, edit }
}

const command = (task, name, directory) =>
	task === 'gen' && name === 'tevmc'
		? [TEVMC, ['gen', directory, '--quiet']]
		: [process.execPath, [...process.execArgv, arm, task, name, join(directory, `out/${name}.cjs`), pipeline]]

const time = (task, name, directory, env) => {
	const [file, args] = command(task, name, directory)
	const started = process.hrtime.bigint()
	const { status, stderr } = spawnSync(file, args, { cwd: directory, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, ...env } })
	const ms = Number(process.hrtime.bigint() - started) / 1e6
	if (status !== 0) throw new Error(`${task} ${name}: ${stderr.slice(-2000)}`)
	return ms
}

let checkouts = 0
const touch = (directory) => {
	const later = new Date(Date.now() + 1000 * ++checkouts)
	for (const file of globSync('{src,lib}/**/*.sol', { cwd: directory })) utimesSync(join(directory, file), later, later)
}

const outputs = (task, name, directory) =>
	task === 'bundle'
		? [readFileSync(join(directory, `out/${name}.cjs`), 'utf8')]
		: globSync('src/**/*.sol.ts', { cwd: directory }).sort().map((file) => readFileSync(join(directory, file), 'utf8'))

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
const summary = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b)
	return { median: quantile(sorted, 0.5), min: sorted[0], max: sorted.at(-1), n: sorted.length }
}

/** Summed RSS of a process and its descendants, sampled every 5 ms. */
const peak = (task, name, directory, env) =>
	new Promise((resolve, reject) => {
		const [file, args] = command(task, name, directory)
		const child = spawn(file, args, { cwd: directory, stdio: 'ignore', env: { ...process.env, ...env } })
		let highest = 0
		const timer = setInterval(() => {
			const parents = new Map()
			const memory = new Map()
			for (const pid of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
				try {
					const stat = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')
					parents.set(Number(pid), Number(stat[1]))
					memory.set(Number(pid), Number(stat[21]) * 4096)
				} catch {}
			}
			let total = 0
			for (const pid of memory.keys()) {
				let at = pid
				while (at > 1 && at !== child.pid) at = parents.get(at) ?? 0
				if (at === child.pid) total += memory.get(pid)
			}
			highest = Math.max(highest, total)
		}, 5)
		child.on('close', (status) => {
			clearInterval(timer)
			status === 0 ? resolve(highest / 1e6) : reject(new Error(`${name} failed`))
		})
	})

const states = ['cold', 'warm', 'checkout']
const report = {
	node: `${process.version} ${process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'}`,
	cpu: `${cpus().length} x ${cpus()[0].model}`,
	contracts: 5 + Number(values.scale),
	loadBefore: loadavg()[0],
}
for (const task of values.tasks.split(',')) {
	const arms = task === 'bundle' ? ['original', 'improved', 'tevmc', 'floor'] : ['original', 'improved', 'tevmc']
	const samples = Object.fromEntries(arms.map((name) => [name, { cold: [], warm: [], checkout: [] }]))
	let compared = 0
	const { directory, edit } = createProject(task)
	const env = { PORT_FLOOR: join(directory, 'floor') }
	const files = globSync('src/**/*.sol', { cwd: directory })
	const useCacheOf = (name) =>
		writeFileSync(join(directory, 'tevm.config.json'), JSON.stringify({ cacheDir: `.tevm-${name}` }))
	for (let round = 0; round < rounds; round++) {
		edit()
		const modules = load({ cwd: directory, ids: files })
		for (const file of files) writeFileSync(join(env.PORT_FLOOR, file.replaceAll('/', '+')), modules[file].code)

		// All arms build in one directory, one after the other, so that bytecode is comparable.
		// Their caches differ: `.tevm/<file>` for the first two, which must not share, `__tevmc__` for tevmc.
		const order = arms.map((_, i) => arms[(i + round) % arms.length])
		const seen = []
		for (const name of order) {
			useCacheOf(name)
			samples[name].cold.push(time(task, name, directory, env))
			seen.push(outputs(task, name, directory))
			samples[name].warm.push(time(task, name, directory, env))
			touch(directory)
			samples[name].checkout.push(time(task, name, directory, env))
			seen.push(outputs(task, name, directory))
		}
		for (const output of seen) {
			if (JSON.stringify(output) !== JSON.stringify(seen[0])) throw new Error(`${task}: arms disagree`)
			compared++
		}
	}
	report[task] = Object.fromEntries(
		arms.map((name) => [name, Object.fromEntries(states.map((state) => [state, summary(samples[name][state])]))]),
	)
	console.log(`\n${task}, ${report.contracts} contracts, ${rounds} rounds, ${compared} outputs identical. ms: median (min-max)`)
	const cell = ({ median, min, max }) => `${median.toFixed(0)} (${min.toFixed(0)}-${max.toFixed(0)})`.padEnd(20)
	console.log(''.padEnd(10), states.map((s) => s.padEnd(20)).join(''))
	for (const name of arms) console.log(name.padEnd(10), states.map((s) => cell(report[task][name][s])).join(''))
	if (values.memory) {
		report[task].peakMB = {}
		for (const name of arms) {
			edit()
			useCacheOf(name)
			report[task].peakMB[name] = await peak(task, name, directory, env)
		}
		console.log('peak RSS, whole process tree, cold, MB:', JSON.stringify(report[task].peakMB))
	}
}
report.loadAfter = loadavg()[0]
console.log(JSON.stringify(report))
