// Counts the system calls between the markers of marked.cjs. Reads strace or qemu -strace output.
import { readFileSync } from 'node:fs'

const counts = {}
let inside = false
for (const line of readFileSync(0, 'latin1').split('\n')) {
	if (line.includes('marker-begin')) inside = true
	else if (line.includes('marker-end')) inside = false
	else if (inside && !line.includes('resumed>')) {
		const name = /^(?:\[pid +\d+\] |\d+ )?([a-z_][a-z0-9_]*)\(/.exec(line)?.[1]
		if (name) counts[name] = (counts[name] ?? 0) + 1
	}
}
const LOOKUPS = [
	'open',
	'openat',
	'stat',
	'lstat',
	'newfstatat',
	'fstatat64',
	'statx',
	'access',
	'faccessat',
	'readlink',
	'readlinkat',
]
const sum = (names) => names.reduce((total, name) => total + (counts[name] ?? 0), 0)
const sorted = Object.fromEntries(Object.entries(counts).sort(([, a], [, b]) => b - a))
console.log(JSON.stringify({ all: sum(Object.keys(counts)), pathLookups: sum(LOOKUPS), counts: sorted }))
