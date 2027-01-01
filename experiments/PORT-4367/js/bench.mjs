// Times the designs on this machine. Every sample is a fresh process, and the designs take turns.
// Usage: node bench.mjs <compare binary> <project from fixture.mjs> [--runs 15] [--packages <repo>/packages]
//
// --packages adds the TypeScript packages the bundler plugins use today. They need `effect` and `resolve` installed
// where node finds them from <repo>/packages.

import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { cpus, platform, release } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const [binary, projectPath, ...options] = process.argv.slice(2)
const option = (name) => (options.includes(name) ? options[options.indexOf(name) + 1] : undefined)
if (!binary || !projectPath) {
	console.error('usage: node bench.mjs <compare binary> <project> [--runs 15] [--packages <repo>/packages]')
	process.exit(2)
}
const runs = Number(option('--runs') ?? 15)
const packages = option('--packages')
const project = resolve(projectPath)
const store = (name) => join(project, `.solgraph-${name}`)
writeFileSync(join(project, 'one.txt'), 'src/Token1.sol')
// Edits go to a copy. In the measured project they would make the warm runs of the other designs stale.
const copy = `${project}-edited`
for (const part of ['src', 'node_modules', 'entries.txt', 'one.txt']) {
	if (!existsSync(join(copy, part))) cpSync(join(project, part), join(copy, part), { recursive: true })
}

const compareIn = (root, design, list, ...more) => [binary, design, '--root', root, ...more, `@${join(root, list)}`]
const compare = (...args) => compareIn(project, ...args)
const typescript = (mode, list) => [
	process.execPath,
	fileURLToPath(new URL('reference.mjs', import.meta.url)),
	packages,
	project,
	mode,
	`--entries=${list}`,
]
const designs = []
for (const list of ['entries.txt', 'one.txt']) {
	const add = (name, command, before) => designs.push({ list, name, command, before, rounds: [], walls: [], cpu: 0 })
	if (packages) {
		add('typescript: resolve', typescript('graph', list))
		add('typescript: bundler cache is warm', typescript('warm', list))
	}
	add('today: any run', compare('today', list))
	add('improved: any run', compare('improved', list))
	add('listing: no store', compare('listing', list))
	add('listing: warm', compare('listing', list, '--store', store(list)))
	add('listing: one file edited', compareIn(copy, 'listing', list, '--store', join(copy, `.solgraph-${list}`)), () =>
		appendFileSync(join(copy, 'src/lib/Fees1.sol'), '\n'),
	)
	add('content: warm', compare('content', list, '--store', store(list)))
}

const run = ([command, ...args]) => {
	const start = performance.now()
	const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 })
	const wall = performance.now() - start
	if (status !== 0) throw error ?? new Error(`${command} ${args.join(' ')}: ${stderr}`)
	const line = JSON.parse(stdout)
	if (line.errorCount) throw new Error(`${command} ${args.join(' ')}: ${line.errors}`)
	if (line.mode === 'warm' && line.hits !== line.entries) throw new Error('the bundler cache is not warm')
	return { wall, line }
}
/** User and system time of all finished children, in ms. Linux only. */
const childCpu = () => {
	if (!existsSync('/proc/self/stat')) return Number.NaN
	const fields = readFileSync('/proc/self/stat', 'latin1').split(') ')[1].split(' ')
	return (Number(fields[13]) + Number(fields[14])) * 10
}
const quantile = (values, q) => values.toSorted((a, b) => a - b)[Math.round((values.length - 1) * q)]

if (packages) for (const list of ['entries.txt', 'one.txt']) run(typescript('fill', list))
// Files written in the last two seconds are read again, so let the project settle and warm everything twice.
await setTimeout(2500)
for (let i = 0; i < 2; i++) for (const { command } of designs) run(command)
for (let i = 0; i < runs; i++) {
	for (let j = 0; j < designs.length; j++) {
		const design = designs[(i + j) % designs.length]
		design.before?.()
		const before = childCpu()
		const { wall, line } = run(design.command)
		design.cpu += childCpu() - before
		design.walls.push(wall)
		design.rounds.push(line.roundUs[0] / 1000)
		design.line = line
	}
}
console.log(
	`${platform()} ${release()}, ${cpus().length} x ${cpus()[0]?.model}, node ${process.version}, n = ${runs}\n`,
)
console.log(
	'| entries | design | in-process ms, median (p25-p75) | process ms, median | CPU ms, mean | opens and lists |',
)
console.log('| --- | --- | --- | --- | --- | --- |')
for (const { list, name, rounds, walls, cpu, line } of designs) {
	const ms = (q) => quantile(rounds, q).toFixed(1)
	const ops = line.ops ? `${line.ops.read + line.ops.real + line.ops.stat} + ${line.ops.list}` : ''
	const mean = Number.isNaN(cpu) ? '' : (cpu / runs).toFixed(0)
	const entries = list === 'one.txt' ? 1 : line.entries
	console.log(
		`| ${entries} | ${name} | ${ms(0.5)} (${ms(0.25)}-${ms(0.75)}) | ${quantile(walls, 0.5).toFixed(0)} | ${mean} | ${ops} |`,
	)
}
