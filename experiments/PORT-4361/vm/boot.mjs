#!/usr/bin/env node
// Boots an arm64 Linux kernel in QEMU system emulation and runs the tests inside it. User-mode QEMU
// cannot emulate 16K or 64K pages, so this is how the page-size claims are checked without hardware.
//   node vm/boot.mjs --qemu qemu-system-aarch64 --kernel vmlinuz-*-generic-64k --root ROOT --node NODE
//     [--cpu cortex-a72] [--extra FILE ...] [--runs 300]     --kernel can be repeated, to compare page sizes
//     [--mutant FILE ...]   negative control: a broken core, with which the live tests must fail
// "inconclusive" means that no two edits had the same timestamp, so the control had nothing to catch.
import { execFileSync, spawnSync } from 'node:child_process'
import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const text = { type: 'string' }
const { values } = parseArgs({
	options: {
		qemu: { ...text, default: 'qemu-system-aarch64' },
		cpu: { ...text, default: 'cortex-a72' },
		runs: { ...text, default: '300' },
		extra: { ...text, multiple: true, default: [] },
		mutant: { ...text, multiple: true, default: [] },
		kernel: { ...text, multiple: true, default: [] },
		root: text,
		node: text,
	},
})
const here = fileURLToPath(new URL('..', import.meta.url))
const packages = realpathSync(fileURLToPath(new URL('../../../packages', import.meta.url)))
const work = mkdtempSync(path.join(tmpdir(), 'solgraph-vm-'))

const parts = []
const directories = new Set()
let inode = 1
/** Appends one entry in the kernel's "newc" cpio format. */
const add = (name, mode, data = Buffer.alloc(0), device = [0, 0]) => {
	const parent = path.posix.dirname(name)
	if (parent !== '.' && !directories.has(parent)) {
		directories.add(parent)
		add(parent, 0o40755)
	}
	if ((mode & 0o170000) === 0o40000) directories.add(name)
	const fields = [inode++, mode, 0, 0, 1, 1700000000, data.length, 0, 0, ...device, name.length + 1, 0]
	const head = Buffer.from(`070701${fields.map((n) => n.toString(16).padStart(8, '0')).join('')}${name}\0`)
	const pad = (n) => Buffer.alloc((4 - (n % 4)) % 4)
	parts.push(head, pad(head.length), data, pad(data.length))
}
const addTree = (from, to, keep = () => true) => {
	const stat = lstatSync(from)
	if (stat.isSymbolicLink()) add(to, 0o120777, Buffer.from(readlinkSync(from)))
	else if (stat.isFile()) add(to, 0o100755, readFileSync(from))
	else for (const name of readdirSync(from)) if (keep(name)) addTree(path.join(from, name), `${to}/${name}`, keep)
}

const init = path.join(work, 'init')
const flags =
	'--target=aarch64-linux-gnu -march=armv8-a -O2 -ffreestanding -fno-stack-protector -static -nostdlib -fuse-ld=lld'
execFileSync(process.env['CLANG'] ?? 'clang', [...flags.split(' '), path.join(here, 'vm/init.c'), '-o', init])
addTree(init, 'init')
add('dev/console', 0o20600, undefined, [5, 1])
addTree(values.node, 'node')
for (const [name, target] of [['lib', 'usr/lib']]) add(name, 0o120777, Buffer.from(target))
const libraries = existsSync(path.join(values.root, 'usr/lib/aarch64-linux-gnu')) ? 'usr/lib' : 'lib'
addTree(path.join(values.root, libraries, 'aarch64-linux-gnu'), 'usr/lib/aarch64-linux-gnu', (name) => name !== 'gconv')
const loader = path.join(values.root, libraries, 'ld-linux-aarch64.so.1')
addTree(realpathSync(loader), 'usr/lib/ld-linux-aarch64.so.1')
const wanted = (name) => !/^(docs?|types|dts|cjs|coverage|.*\.(map|md|mdx|ts))$/.test(name)
for (const name of [
	'index.js',
	'graph.js',
	'test',
	'solgraph.linux-arm64.node',
	'solgraph.linux-x64.node',
	'package.json',
]) {
	addTree(path.join(here, name), `repo/experiments/PORT-4361/${name}`)
}
for (const name of [
	'effect',
	'fast-check',
	'pure-rand',
	'resolve',
	'is-core-module',
	'path-parse',
	'hasown',
	'function-bind',
	'es-errors',
	'@standard-schema',
]) {
	addTree(
		path.join(here, 'node_modules', name),
		`repo/experiments/PORT-4361/node_modules/${name}`,
		name === 'effect' ? (file) => wanted(file) && file !== 'src' : wanted,
	)
}
addTree(
	path.join(packages, 'resolutions/src'),
	'repo/packages/resolutions/src',
	(name) => !name.endsWith('.spec.ts') && name !== 'fixtures',
)
add('repo/packages/resolutions/package.json', 0o100644, Buffer.from('{"type":"module"}'))
for (const file of values.extra) addTree(file, `extra/${path.basename(file)}`)
for (const file of values.mutant) addTree(file, `mutant/${path.basename(file)}`)
add(
	'test.mjs',
	0o100644,
	Buffer.from(`
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { release } from 'node:os'
const page = /KernelPageSize:\\s+(\\d+) kB/.exec(readFileSync('/proc/self/smaps', 'utf8'))[1]
console.log('VM kernel', release(), 'page size', page, 'KiB', 'node', process.version, process.arch)
console.log('VM cpu', /CPU part.*/.exec(readFileSync('/proc/cpuinfo', 'utf8'))[0], /Features.*/.exec(readFileSync('/proc/cpuinfo', 'utf8'))[0])
const require = createRequire('/')
writeFileSync('/tmp/B.sol', 'pragma solidity ^0.8.20;\\ncontract B {}\\n')
const list = (directory) => existsSync(directory) ? readdirSync(directory) : []
for (const name of list('/extra')) {
	try {
		const native = require('/extra/' + name)
		const call = native.moduleFactoryJs ?? native.moduleFactorySync
		if (!call) { console.log('VM extra', name, 'loads'); continue }
		const graph = await call('/tmp/A.sol', 'pragma solidity ^0.8.20;\\nimport "./B.sol";\\n', [], [])
		console.log('VM extra', name, 'loads, modules:', Object.keys(graph).length)
	} catch (error) { console.log('VM extra', name, 'does not load:', error.message) }
}
for (const file of ['package', 'live', 'parity']) {
	const pattern = file === 'parity' ? ['--test-name-pattern=random'] : []
	const run = spawnSync('/node', ['--test-reporter=tap', ...pattern, '/repo/experiments/PORT-4361/test/' + file + '.test.mjs'], { encoding: 'utf8', env: { ...process.env, FUZZ_RUNS: '${values.runs}' } })
	console.log(run.stdout.split('\\n').filter((line) => /^(not )?ok|^    error|^# (pass|fail|skipped)/.test(line)).map((line) => 'VM ' + line).join('\\n'))
	if (run.status !== 0) console.log('VM status', run.status, run.signal, run.stderr.slice(0, 500))
}
for (const name of list('/mutant')) {
	copyFileSync('/mutant/' + name, '/repo/experiments/PORT-4361/solgraph.linux-arm64.node')
	const run = spawnSync('/node', ['--test-reporter=tap', '/repo/experiments/PORT-4361/test/live.test.mjs'], { encoding: 'utf8', env: { ...process.env, FUZZ_RUNS: '${values.runs}' } })
	const failed = [...run.stdout.matchAll(/^not ok \\d+ - (.*)$/gm)].map(([, title]) => title)
	const verdict = failed.length ? 'ok' : /^# 0 of 2000 edits|^0 of 2000 edits/m.test(run.stdout) ? 'inconclusive' : 'not ok'
	console.log('VM', verdict, '- negative control', name, failed.length ? 'is caught by: ' + failed.join('; ') : 'passes the live tests')
}
`),
)
add('TRAILER!!!', 0)
const initrd = path.join(work, 'initrd')
writeFileSync(initrd, Buffer.concat(parts))
const machine =
	`-M virt -cpu ${values.cpu} -smp 2 -m 2048 -display none -monitor none -serial stdio -no-reboot -nic none`.split(' ')
for (const kernel of values.kernel) {
	const boot = ['-kernel', kernel, '-initrd', initrd, '-append', 'console=ttyAMA0 quiet panic=-1 rdinit=/init']
	const run = spawnSync(values.qemu, [...machine, ...boot], {
		encoding: 'utf8',
		timeout: 1200000,
		maxBuffer: 1 << 28,
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	const lines = run.stdout.split(/\r?\n/)
	console.log(lines.filter((line) => line.startsWith('VM ')).join('\n') || lines.slice(-40).join('\n'))
	if (run.error) throw run.error
	if (/^VM not ok/m.test(run.stdout) || !/^VM # pass/m.test(run.stdout)) process.exitCode = 1
}
