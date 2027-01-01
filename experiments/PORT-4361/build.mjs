#!/usr/bin/env node
// Builds the native core with nothing but clang and lld. No sysroot, libc headers or node-gyp.
//   node build.mjs [arm64] [x64] [--out DIR] [--arm64-alignment BYTES]
// A smaller alignment is only useful as a negative control: 64K-page kernels must refuse it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const here = path.dirname(fileURLToPath(import.meta.url))
const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { out: { type: 'string', default: here }, 'arm64-alignment': { type: 'string', default: '65536' } },
})
const targets = {
	// Baseline ARMv8.0, so Cortex-A53/A72 boards work. PAC/BTI are hint instructions there.
	arm64: [
		'--target=aarch64-linux-gnu',
		'-march=armv8-a',
		'-mbranch-protection=standard',
		`-Wl,-z,max-page-size=${values['arm64-alignment']}`,
	],
	x64: ['--target=x86_64-linux-gnu', '-march=x86-64'],
}
mkdirSync(values.out, { recursive: true })
for (const arch of positionals.length ? positionals : ['arm64', 'x64']) {
	const output = path.join(values.out, `solgraph.linux-${arch}.node`)
	const flags = targets[arch]
	if (!flags) throw new Error(`Unknown target ${arch}`)
	execFileSync(
		process.env['CLANG'] ?? 'clang',
		[
			...flags,
			...'-std=gnu11 -O2 -ffreestanding -fno-stack-protector -fno-strict-aliasing -fvisibility=hidden -fPIC'.split(' '),
			...'-fno-asynchronous-unwind-tables -Wall -Wextra -Werror -shared -nostdlib -fuse-ld=lld'.split(' '),
			...'-Wl,-z,now -Wl,-z,relro -Wl,-z,noexecstack -Wl,--hash-style=both -Wl,--build-id=sha1 -s'.split(' '),
			path.join(here, 'native/solgraph.c'),
			'-o',
			output,
		],
		{ stdio: 'inherit' },
	)
	console.log(`${path.relative(process.cwd(), output)} ${statSync(output).size} bytes`)
}
