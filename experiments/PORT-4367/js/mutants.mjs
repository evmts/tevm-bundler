// Breaks the resolver in one place at a time and checks that the tests notice.
// Usage: node mutants.mjs <empty directory>   (set CARGO_TARGET_DIR to reuse built dependencies)

import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = process.argv[2]
if (!directory) {
	console.error('usage: node mutants.mjs <empty directory>')
	process.exit(2)
}
/** What breaks, and the edit that breaks it. */
const mutants = {
	'nothing (control: the tests must pass)': ['graph', '', ''],
	'ignore the package version': ['graph', 'record.package == package && !is_racy', '!is_racy'],
	'trust a file that changed while it was read': ['graph', 'package && !is_racy(record)', 'package'],
	'trust the listing of a hard-linked project file': ['graph', 'record.hard_links > 1', 'false'],
	'ignore the creation time': [
		'graph',
		'stamp == Some(record.stamp)',
		'stamp.map(|s| (s.size, s.modified)) == Some((record.stamp.size, record.stamp.modified))',
	],
	'accept Win32 aliases': ['graph', '&& is_win32_alias(name)', '&& is_win32_alias(name) && false'],
	'use the spelling of the import as the id': ['graph', 'join(dir, &entry.name)', 'join(dir, name)'],
	'do not report a wrong case': ['graph', '(portable != literal.path)', 'false'],
	'let a link leave its remapping': ['graph', '!is_within(target, path)', 'false'],
	'let an unsaved buffer reach other graphs': [
		'graph',
		'graph.modules.insert(id.clone(), Arc::new(module));',
		'self.modules.insert(id.clone(), Arc::new(module));',
	],
	'keep old listings on refresh': ['graph', 'self.dirs.clear();', ''],
	'keep old paths on refresh': ['graph', 'self.reals.clear();', ''],
	'skip the checksum of the store': ['store', 'blake3::hash(reader.0) != ', 'false && blake3::hash(reader.0) != '],
	'trust lengths in the store': ['store', '.filter(|text| text.len() >= 2)?', '.unwrap_or_default()'],
}

const root = resolve(directory)
const core = fileURLToPath(new URL('../core', import.meta.url))
const read = (file) => readFileSync(join(core, `src/${file}.rs`), 'utf8')
for (const [name, [file, from]] of Object.entries(mutants)) {
	if (from && read(file).split(from).length !== 2) throw new Error(`"${name}" must match once in ${file}.rs`)
}
mkdirSync(root, { recursive: true })
cpSync(core, join(root, 'core'), { recursive: true })
writeFileSync(join(root, 'Cargo.toml'), '[workspace]\nmembers = ["core"]\nresolver = "2"\n')
let wrong = 0
for (const [name, [file, from, to]] of Object.entries(mutants)) {
	const source = read(file)
	for (const each of ['graph', 'store']) cpSync(join(core, `src/${each}.rs`), join(root, `core/src/${each}.rs`))
	writeFileSync(
		join(root, `core/src/${file}.rs`),
		source.replace(from, () => to),
	)
	const { status, stdout, stderr } = spawnSync('cargo', ['test', '-p', 'solgraph', '--test', 'model'], {
		cwd: root,
		encoding: 'utf8',
		maxBuffer: 1 << 28,
	})
	if (!stdout.includes('test result')) throw new Error(`"${name}" does not build:\n${stderr}`)
	const failed = [...stdout.matchAll(/^test (\S+) \.\.\. FAILED$/gm)].map(([, test]) => test)
	const expected = from === '' ? status === 0 : status !== 0
	if (!expected) wrong++
	console.log(`${expected ? 'ok   ' : 'WRONG'} ${name}: ${failed.length ? failed.join(', ') : 'all tests pass'}`)
}
process.exitCode = wrong ? 1 : 0
