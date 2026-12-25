// Tests the assumption `Freshness::Listing` rests on, on a real volume: after each kind of change, does a warm run
// return what reading every file returns? Run it on the volume you care about (NTFS, ReFS Dev Drive, a network share).
// Usage: node staleness.mjs <compare binary> <directory on that volume>
//
// Exit code 1 means a change was missed that the design promises to see.

import { spawnSync } from 'node:child_process'
import {
	appendFileSync,
	closeSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { platform, release } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

const [binary, volume] = process.argv.slice(2)
if (!binary || !volume) {
	console.error('usage: node staleness.mjs <compare binary> <directory on the volume to test>')
	process.exit(2)
}
const OLD = 'contract B { uint constant x = 1; }\n'
const NEW = 'contract B { uint constant x = 2; }\n'
const PACKED_AT = new Date('1985-10-26T08:15:00Z')
const extract = (path, text) => {
	writeFileSync(path, text)
	utimesSync(path, PACKED_AT, PACKED_AT)
}
const manifest = (version) => `{"name":"pkg","version":"${version}"}\n`

/** `promised` says whether the design claims to see the change on NTFS. `later` runs after the check. */
const cases = [
	{ name: 'overwrite with the same size', file: 'src/B.sol', promised: true, change: (f) => writeFileSync(f, NEW) },
	{ name: 'append', file: 'src/B.sol', promised: true, change: (f) => appendFileSync(f, '\n') },
	{
		name: 'write a new file and rename it over the old one',
		file: 'src/B.sol',
		promised: true,
		change: (f) => {
			writeFileSync(`${f}.tmp`, NEW)
			renameSync(`${f}.tmp`, f)
		},
	},
	{
		name: 'write through another hard link, project file',
		file: 'src/B.sol',
		promised: true,
		before: (f, root) => linkSync(f, join(root, 'other.sol')),
		change: (_, root) => writeFileSync(join(root, 'other.sol'), NEW),
	},
	{
		name: 'reinstall in place: same size and time, new version',
		file: 'node_modules/pkg/B.sol',
		promised: true,
		change: (f, root) => {
			for (const path of [f, join(root, 'node_modules/pkg/package.json')]) unlinkSync(path)
			extract(f, NEW)
			extract(join(root, 'node_modules/pkg/package.json'), manifest('1.0.1'))
		},
	},
	{
		name: 'write, but keep the file open',
		file: 'src/B.sol',
		promised: false,
		change: (f, _, state) => {
			state.fd = openSync(f, 'r+')
			writeSync(state.fd, NEW)
		},
		later: (state) => closeSync(state.fd),
	},
	{
		name: 'write through another hard link, package file',
		file: 'node_modules/pkg/B.sol',
		promised: false,
		before: (f, root) => linkSync(f, join(root, 'other.sol')),
		change: (_, root) => writeFileSync(join(root, 'other.sol'), NEW),
	},
	{
		name: 'overwrite with the same size and put the old time back',
		file: 'src/B.sol',
		promised: false,
		change: (f) => {
			const { atime, mtime } = statSync(f)
			writeFileSync(f, NEW)
			utimesSync(f, atime, mtime)
		},
	},
]

const base = mkdtempSync(join(resolve(volume), 'staleness-'))
const run = (design, test) => {
	const graph = join(test.root, `${design}.json`)
	const store = design === 'listing' ? ['--store', join(test.root, 'store')] : []
	const args = [design, '--root', test.root, ...store, '--graph', graph, 'src/A.sol']
	const { status, stderr, error } = spawnSync(binary, args, { encoding: 'utf8' })
	if (status !== 0) throw error ?? new Error(stderr)
	return readFileSync(graph, 'utf8')
}
for (const [i, test] of cases.entries()) {
	test.root = join(base, `case-${i}`)
	test.state = {}
	for (const dir of ['src', 'node_modules/pkg']) mkdirSync(join(test.root, dir), { recursive: true })
	const spec = test.file.startsWith('src/') ? './B.sol' : 'pkg/B.sol'
	writeFileSync(join(test.root, 'src/A.sol'), `import "${spec}";\n`)
	extract(join(test.root, 'node_modules/pkg/package.json'), manifest('1.0.0'))
	const file = join(test.root, test.file)
	if (test.file.startsWith('src/')) writeFileSync(file, OLD)
	else extract(file, OLD)
	test.before?.(file, test.root)
}
await setTimeout(2500)
for (const test of cases) for (let i = 0; i < 2; i++) run('listing', test)
for (const test of cases) test.change(join(test.root, test.file), test.root, test.state)
await setTimeout(2500)
let broken = 0
console.log(`${platform()} ${release()}, ${base}\n\n| change | warm run | promised on NTFS |\n| --- | --- | --- |`)
for (const test of cases) {
	const seen = run('listing', test) === run('content', test)
	test.later?.(test.state)
	if (test.promised && !seen) broken++
	console.log(`| ${test.name} | ${seen ? 'sees it' : 'MISSES IT'} | ${test.promised ? 'yes' : 'no'} |`)
}
process.exitCode = broken ? 1 : 0
