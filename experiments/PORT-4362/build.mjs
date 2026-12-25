#!/usr/bin/env node
// Builds one addon per CPU architecture for every Linux libc, from any host with rustc and the
// `*-unknown-linux-musl` standard libraries. Nothing is linked from a libc: no sysroot, no C
// compiler, and no cross toolchain are needed.
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectElf } from './test/elf.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const native = join(here, 'native')
const output = join(here, 'package', 'prebuilds')
const targetDir = process.env.CARGO_TARGET_DIR ?? join(native, 'target')
const cargo = process.env.CARGO ?? 'cargo'
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options })
const ask = (command, args) => execFileSync(command, args, { encoding: 'utf8' }).trim()

const rustc = process.env.RUSTC ?? 'rustc'
const host = /host: (.+)/.exec(ask(rustc, ['-vV']))?.[1] ?? ''
const lld = process.env.LLD ?? join(ask(rustc, ['--print', 'sysroot']), 'lib/rustlib', host, 'bin/rust-lld')

mkdirSync(output, { recursive: true })
for (const [arch, triple] of [
	['arm64', 'aarch64-unknown-linux-musl'],
	['x64', 'x86_64-unknown-linux-musl'],
]) {
	run(
		cargo,
		['rustc', '--release', '--crate-type', 'staticlib', '--target', triple, '--target-dir', targetDir, '-j', '3'],
		{
			cwd: native,
			env: { ...process.env, RUSTFLAGS: '-C relocation-model=pic' },
		},
	)
	const addon = join(output, `linux-${arch}.node`)
	run(lld, [
		...['-flavor', 'gnu', '-shared', '-o', addon, '-soname', `sol-imports-linux-${arch}.node`],
		...['--undefined', 'napi_register_module_v1', '--undefined', 'node_api_module_get_api_version_v1'],
		...['--version-script', join(native, 'exports.map'), '--gc-sections', '--icf=all', '-O2', '--strip-all'],
		// Loadable by old and new dynamic linkers, on kernels with 4, 16, and 64 KiB pages.
		...['--hash-style=both', '--pack-dyn-relocs=none', '-z', 'max-page-size=65536', '-z', 'now', '--build-id=none'],
		join(targetDir, triple, 'release', 'libsol_imports.a'),
	])
	const elf = inspectElf(addon)
	const foreign = [...elf.needed, ...elf.imports.filter((name) => !name.startsWith('napi_'))]
	if (elf.arch !== arch || foreign.length > 0) throw new Error(`${addon} depends on ${foreign.join(', ')}`)
	console.log(`${addon}: ${statSync(addon).size} bytes, needs [${elf.needed}], imports ${elf.imports.length} symbols`)
}
