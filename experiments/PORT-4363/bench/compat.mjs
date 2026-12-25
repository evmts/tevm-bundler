#!/usr/bin/env node
/**
 * Loads each addon under each glibc and each Node build, in a real userland of that version, and lets the
 * addon do its job on a small project. This runs natively; only the C library and Node differ.
 *
 *   node bench/compat.mjs <node binary,...> <glibc directory,...> <addon>...
 *
 * A glibc directory is an unpacked libc6, libstdc++6, libgcc, and libatomic1 package. "host" is this machine.
 */
import { spawnSync } from 'node:child_process'
import { globSync } from 'node:fs'
import path from 'node:path'
import { PRAGMA, tempDir, write } from '../test/project.mjs'

const probe = `
const { versions, argv, report } = process
const [addon, root] = argv.slice(-2)
const entry = root + '/A.sol'
const say = (text) => console.log(JSON.stringify({ glibc: report.getReport().header.glibcVersionRuntime, node: versions.node, text }))
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const list = (items) => new Uint8Array(Buffer.concat(items.flatMap((i) => typeof i === 'string' ? [u32(i.length), Buffer.from(i)] : [u32(i)])))
try {
	const m = require(addon)
	if (m.moduleFactoryJs) m.moduleFactoryJs(entry, require('fs').readFileSync(entry, 'utf8')).then((g) => say('works, ' + Object.keys(g).length + ' files'), (e) => say('fails: ' + e.message))
	else if (m.Project) new m.Project().refresh([entry]).then((g) => say('works, ' + g.files.length + ' files'), (e) => say('fails: ' + e.message))
	else say('works, ' + new Uint32Array(m.refresh(m.open(list([1, 4, root, 0, 0])), list([1, entry])))[1] + ' files')
} catch (e) { say('does not load: ' + e.message.split('\\n')[0].replace(/^.*?: /, '').replace(/ \\(required by.*/, '')) }`

const [nodes = '', libcs = '', ...addons] = process.argv.slice(2)
const root = write(tempDir(), { 'A.sol': `${PRAGMA}import "./B.sol";\n`, 'B.sol': `${PRAGMA}import "./A.sol";\n` })
console.log('| addon | Node | glibc | result |\n|---|---|---|---|')
for (const addon of addons) {
	for (const node of nodes.split(',')) {
		for (const libc of libcs.split(',')) {
			const command = [node, '-e', probe, path.resolve(addon), root]
			if (libc !== 'host') {
				const lib = path.join(libc, 'lib/x86_64-linux-gnu')
				const loader = globSync(['ld-2.*.so', 'ld-linux-x86-64.so.2'], { cwd: lib }).sort()[0] ?? ''
				command.unshift(
					path.join(lib, loader),
					'--library-path',
					`${lib}:${path.join(libc, 'usr/lib/x86_64-linux-gnu')}`,
				)
			}
			const [file = '', ...args] = command
			const run = spawnSync(file, args, { encoding: 'utf8' })
			const {
				glibc,
				node: version,
				text,
			} = run.stdout ? JSON.parse(run.stdout) : { glibc: libc, node, text: run.stderr.split('\n')[0] }
			console.log(`| ${path.basename(path.dirname(addon))}/${path.basename(addon)} | ${version} | ${glibc} | ${text} |`)
		}
	}
}
