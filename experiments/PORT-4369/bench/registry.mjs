/**
 * What an Intel Mac, or x64 Node under Rosetta, gets from npm today.
 *
 * Installs the published packages with npm's `--os` and `--cpu` overrides, looks for a
 * native binary, and runs the published loader with the platform overridden. This
 * exercises installer and loader logic on any host. It does not execute macOS code.
 *
 *   node bench/registry.mjs <empty work directory>
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? 'registry-check')
const targets = [
	{ parent: '0.1.0', platform: '0.1.0' },
	{ parent: '1.0.0-next.148' },
	{ parent: '1.0.0-rc.151', platform: '1.0.0-rc.151' },
]
const load = `
Object.defineProperty(process, 'platform', { value: 'darwin' })
Object.defineProperty(process, 'arch', { value: process.env.LOADER_ARCH })
try { require('@tevm/runtime-rs'); console.log('loaded') }
catch (error) { console.log(error.message + ' | ' + error.cause?.at(-1)?.message.split('\\n')[0]) }`

for (const { parent, platform } of targets) {
	const directory = path.join(root, parent)
	mkdirSync(directory, { recursive: true })
	const manifest = {
		private: true,
		dependencies: { '@tevm/runtime-rs': parent },
		// 1.0.0-rc.151 lists no platform packages, so add the matching one by hand to give it every chance.
		// npm applies `--os` and `--cpu` to optional dependencies only.
		optionalDependencies: platform ? { '@tevm/runtime-rs-darwin-x64': platform } : {},
	}
	writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest))
	const install = spawnSync(
		'npm',
		['install', '--os=darwin', '--cpu=x64', '--ignore-scripts', '--no-audit', '--no-fund'],
		{ cwd: directory, encoding: 'utf8' },
	)
	const installed = globSync('node_modules/@tevm/*/package.json', { cwd: directory }).map((file) => {
		const { name, version } = JSON.parse(readFileSync(path.join(directory, file), 'utf8'))
		return `${name}@${version}`
	})
	const run = (arch) =>
		execFileSync(process.execPath, ['-e', load], {
			cwd: directory,
			encoding: 'utf8',
			env: { ...process.env, LOADER_ARCH: arch },
		}).trim()
	console.log(
		JSON.stringify(
			{
				requested: { ...manifest.dependencies, ...manifest.optionalDependencies },
				npmExit: install.status,
				installed,
				nativeBinaries: globSync('node_modules/**/*.node', { cwd: directory }),
				loaderAsDarwinX64: run('x64'),
				loaderAsDarwinArm64: run('arm64'),
			},
			null,
			2,
		),
	)
}
