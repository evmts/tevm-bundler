// Builds the FreeBSD platform packages from one portable artifact.
//
//   node build.mjs [output directory]
//
// Needs rustc with the wasm32-unknown-unknown target. The host may be any OS.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const wrapper = join(here, '../../packages/resolutions-rs/npm/freebsd-x64')

/** Compiles the scanner and returns the path of the WebAssembly module. */
export const buildCore = (output) => {
	mkdirSync(output, { recursive: true })
	const file = join(output, 'core.wasm')
	execFileSync(
		'rustc',
		[
			...['--edition', '2021', '--target', 'wasm32-unknown-unknown', '--crate-type', 'cdylib'],
			...['opt-level=3', 'panic=abort', 'lto=fat', 'strip=symbols', 'target-feature=+simd128'].flatMap((flag) => [
				'-C',
				flag,
			]),
			...['-o', file, join(here, 'core/scan.rs')],
		],
		{ stdio: 'inherit', env: { ...process.env, SOURCE_DATE_EPOCH: '0' } },
	)
	return file
}

/** Writes one publishable platform package per CPU. Only `package.json` differs. */
export const buildPackages = (output) => {
	const core = buildCore(output)
	const manifest = JSON.parse(readFileSync(join(wrapper, 'package.json'), 'utf8'))
	return ['x64', 'arm64'].map((cpu) => {
		const directory = join(output, `freebsd-${cpu}`)
		mkdirSync(directory, { recursive: true })
		const name = manifest.name.replace(/x64$/, cpu)
		const next = {
			...manifest,
			name,
			cpu: [cpu],
			main: 'index.cjs',
			files: ['index.cjs', 'core.wasm'],
			engines: { node: '>= 16.7' },
		}
		writeFileSync(join(directory, 'package.json'), `${JSON.stringify(next, null, '\t')}\n`)
		writeFileSync(
			join(directory, 'README.md'),
			`# \`${name}\`\n\nThe portable FreeBSD ${cpu} build of \`@tevm/resolutions-rs\`\n`,
		)
		copyFileSync(join(here, 'core/index.cjs'), join(directory, 'index.cjs'))
		copyFileSync(core, join(directory, 'core.wasm'))
		return directory
	})
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const packages = buildPackages(resolve(process.argv[2] ?? join(here, 'dist')))
	for (const directory of packages) {
		const digest = (name) =>
			createHash('sha256')
				.update(readFileSync(join(directory, name)))
				.digest('hex')
		console.log(`${directory}\n  core.wasm ${digest('core.wasm')}\n  index.cjs ${digest('index.cjs')}`)
	}
}
