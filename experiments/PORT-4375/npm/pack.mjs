// Assembles the npm package: one static tevmc, one static solc, the bundler plugin.
// The manifest has no `libc` field on purpose. The same tarball installs on Alpine and on Debian,
// so there is no libc to detect and no second package to publish or forget.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Refuses an executable that needs a dynamic loader, because that one would be tied to a libc. */
export const assertStatic = (path) => {
	const elf = readFileSync(path)
	if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2) throw new Error(`${path} is not a 64-bit ELF file`)
	if (elf.readUInt16LE(18) !== 62) throw new Error(`${path} is not an x86-64 file`)
	const headers = Number(elf.readBigUInt64LE(32))
	const size = elf.readUInt16LE(54)
	const count = elf.readUInt16LE(56)
	for (let i = 0; i < count; i++) {
		if (elf.readUInt32LE(headers + i * size) === 3) throw new Error(`${path} asks for a dynamic loader`)
	}
}

export const pack = ({ tevmc, solc, out }) => {
	const here = fileURLToPath(new URL('..', import.meta.url))
	const directory = join(resolve(out), 'package')
	mkdirSync(join(directory, 'bin'), { recursive: true })
	for (const [name, source] of Object.entries({ tevmc, solc })) {
		assertStatic(source)
		copyFileSync(source, join(directory, 'bin', name))
	}
	copyFileSync(join(here, 'plugin/index.mjs'), join(directory, 'index.mjs'))
	copyFileSync(join(here, 'npm/solc-wasm.mjs'), join(directory, 'bin/solc-wasm.mjs'))
	const manifest = {
		name: 'tevmc-linux-x64-experiment',
		version: '0.0.0',
		private: true,
		description: 'PORT-4375 experiment, not for publication',
		type: 'module',
		os: ['linux'],
		cpu: ['x64'],
		bin: { tevmc: 'bin/tevmc', 'solc-wasm': 'bin/solc-wasm.mjs' },
		exports: './index.mjs',
		files: ['bin', 'index.mjs'],
	}
	writeFileSync(join(directory, 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`)
	const [{ filename, size, unpackedSize }] = JSON.parse(
		execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', resolve(out)], {
			cwd: directory,
			encoding: 'utf8',
		}),
	)
	return { tarball: join(resolve(out), filename), size, unpackedSize }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [out] = process.argv.slice(2)
	if (!out) throw new Error('usage: node npm/pack.mjs OUT_DIR   (needs TEVMC and TEVMC_SOLC)')
	console.log(JSON.stringify(pack({ tevmc: process.env.TEVMC, solc: process.env.TEVMC_SOLC, out })))
}
