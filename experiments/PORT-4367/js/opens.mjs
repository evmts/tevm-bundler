// Counts how often a Windows program opened something below a directory, from a Wine file trace.
// This is independent of any counter inside the program.
// Usage: WINEDEBUG=-all,trace+file wine program.exe ... 2> trace.txt; node opens.mjs trace.txt 'C:\app'

import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

const [trace, root] = process.argv.slice(2)
if (!trace || !root) {
	console.error('usage: node opens.mjs <trace file> <directory>')
	process.exit(2)
}
const normalize = (path) =>
	path
		.replaceAll('\\', '/')
		.replace(/^\/\/\?\//, '')
		.toLowerCase()
const below = `${normalize(root)}/`
/** Each of these reaches the file system once, whether or not it succeeds. */
const kinds = {
	CreateFileW: 'open',
	GetFileAttributesW: 'open',
	GetFileAttributesExW: 'open',
	FindFirstFileExW: 'list',
	DeleteFileW: 'write',
	MoveFileWithProgressW: 'write',
}
const counts = { open: 0, list: 0, write: 0, queries: 0 }
const paths = new Set()
let started = false
for await (const line of createInterface({ input: createReadStream(trace, 'latin1') })) {
	const call = /^[0-9a-f]+:trace:file:(\w+) \(?(?:L"((?:[^"\\]|\\.)*)")?/.exec(line)
	if (!call) continue
	const [, name, literal] = call
	if (name === 'NtQueryDirectoryFile' && started) counts.queries++
	const kind = kinds[name]
	if (!kind || literal === undefined) continue
	const path = normalize(literal.replaceAll('\\\\', '\\'))
	if (!`${path}/`.startsWith(below)) continue
	started = true
	counts[kind]++
	if (kind === 'open') paths.add(path)
}
console.log(JSON.stringify({ ...counts, total: counts.open + counts.list, distinctPathsOpened: paths.size }))
