#!/usr/bin/env node
/** Builds native/solgraph.linux-x64.node with any of gcc, clang, or `zig cc`. No headers, no libc, no package. */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const flags = [
	...['-std=gnu11', '-O2', '-shared', '-fPIC', '-ffreestanding', '-nostdlib', '-fno-stack-protector'],
	...['-fvisibility=hidden', '-fno-asynchronous-unwind-tables', '-fno-math-errno', '-Wall', '-Wextra', '-Werror'],
	...['-Wl,-z,noexecstack', '-Wl,-z,relro', '-Wl,-z,now', '-Wl,--build-id=none', '-Wl,--hash-style=gnu', '-s'],
]

/** @param {string} out @param {string[]} [extra] */
export const build = (out, extra = []) => {
	const [cc = 'cc', ...args] = (process.env['CC'] ?? 'cc').split(' ')
	const run = spawnSync(cc, [...args, ...flags, ...extra, '-o', out, path.join(here, 'solgraph.c')], {
		encoding: 'utf8',
	})
	if (run.status !== 0) throw new Error(`${cc} failed: ${run.error?.message ?? run.stderr}`)
	return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	console.log(build(process.argv[2] ?? path.join(here, 'solgraph.linux-x64.node'), process.argv.slice(3)))
}
