#!/usr/bin/env node
// Which ways of getting `node_modules` into an Alpine arm64 container give a working resolver?
//
//   node install-matrix.mjs --repo <tevm-bundler checkout> --today <dir with tevm_resolutions_rs.*.node> \
//     --work <empty dir> --runner <command that runs arm64 musl Node> [--work-inside <path of --work in the runner>]
//
// npm does every install. A registry on 127.0.0.1 serves three designs:
//   today:  the repo's own loader and platform manifests, with binaries built by release.yml's command
//   fat:    `../current-stack`, the same binaries for every Linux target in one package
//   single: this experiment's package
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
const { values: options } = parseArgs({
	options: {
		repo: { type: 'string' },
		today: { type: 'string' },
		work: { type: 'string' },
		runner: { type: 'string' },
		'work-inside': { type: 'string' },
		published: { type: 'boolean', default: false },
	},
})
const work = resolve(options.work)
const inside = (path) => path.replace(work, options['work-inside'] ?? work)
if (existsSync(work) && readdirSync(work).length > 0) throw new Error(`${work} is not empty`)
mkdirSync(work, { recursive: true })

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, '\t'))

// The registry.
const packuments = {}
const tarballs = {}
let origin = ''
const publish = (directory) => {
	const manifest = readJson(join(directory, 'package.json'))
	const pack = [
		'pack',
		directory,
		'--ignore-scripts',
		'--silent',
		'--pack-destination',
		work,
		'--cache',
		join(work, 'npm-cache'),
	]
	const file = execFileSync('npm', pack, { encoding: 'utf8' }).trim().split('\n').at(-1)
	const bytes = readFileSync(join(work, file))
	tarballs[`/${file}`] = bytes
	const dist = {
		tarball: `${origin}/${file}`,
		integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
	}
	packuments[manifest.name] = {
		name: manifest.name,
		'dist-tags': { latest: manifest.version },
		versions: { [manifest.version]: { ...manifest, dist } },
	}
	return bytes.length
}
const server = createServer((request, response) => {
	const path = decodeURIComponent(request.url)
	const body = tarballs[path] ?? (packuments[path.slice(1)] && JSON.stringify(packuments[path.slice(1)]))
	response.writeHead(body ? 200 : 404).end(body ?? '{}')
})
await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
origin = `http://127.0.0.1:${server.address().port}`

// `napi pre-publish` adds the platform packages to the published manifest as optional dependencies.
const source = join(options.repo, 'packages/resolutions-rs')
const parent = join(work, 'packages/today')
mkdirSync(parent, { recursive: true })
for (const file of ['index.js', 'index.d.ts', 'README.md']) copyFileSync(join(source, file), join(parent, file))
const manifest = readJson(join(source, 'package.json'))
const optionalDependencies = {}
const platformSizes = {}
const fat = join(work, 'packages/fat')
cpSync(join(here, '..', 'current-stack'), fat, { recursive: true })
for (const platform of readdirSync(join(source, 'npm'))) {
	const directory = join(work, 'packages', platform)
	cpSync(join(source, 'npm', platform), directory, { recursive: true })
	const { name, version, main } = readJson(join(directory, 'package.json'))
	const binary = join(options.today, main)
	if (existsSync(binary)) {
		copyFileSync(binary, join(directory, main))
		if (platform.startsWith('linux-')) copyFileSync(binary, join(fat, main))
	}
	if (!existsSync(binary)) writeFileSync(join(directory, main), 'not built for this comparison\n')
	optionalDependencies[name] = version
	const bytes = publish(directory)
	if (existsSync(binary)) platformSizes[platform] = bytes
}
writeJson(join(parent, 'package.json'), {
	...manifest,
	scripts: undefined,
	devDependencies: undefined,
	optionalDependencies,
})
const sizes = {
	today: publish(parent),
	platforms: platformSizes,
	fat: publish(fat),
	single: publish(join(here, '..', 'package')),
}

const run = promisify(execFile)
const npm = async (cwd, args, registry = origin) => {
	const common = [
		'--ignore-scripts',
		'--no-audit',
		'--no-fund',
		'--registry',
		registry,
		'--cache',
		join(work, 'npm-cache'),
	]
	const environment = { ...process.env, npm_config_update_notifier: 'false' }
	return run('npm', [...args, ...common], { cwd, env: environment }).then(
		() => 0,
		(error) => error.code ?? 1,
	)
}
const host = (os, cpu, libc) => ['--os', os, '--cpu', cpu, ...(libc ? ['--libc', libc] : [])]
const alpine = host('linux', 'arm64', 'musl')
const scenarios = {
	'npm install on Alpine arm64': (cwd) => npm(cwd, ['install', ...alpine]),
	'deps stage on Debian arm64, COPY to Alpine': (cwd) => npm(cwd, ['install', ...host('linux', 'arm64', 'glibc')]),
	'install on macOS arm64, bind mount into Alpine': (cwd) => npm(cwd, ['install', ...host('darwin', 'arm64')]),
	'deps stage on x64 Alpine, COPY to arm64 image': (cwd) => npm(cwd, ['install', ...host('linux', 'x64', 'musl')]),
	'npm install --omit=optional on Alpine arm64': (cwd) => npm(cwd, ['install', '--omit=optional', ...alpine]),
	'lockfile rebuilt from a macOS node_modules, npm ci on Alpine arm64': async (cwd) => {
		const first = await npm(cwd, ['install', '--no-package-lock', ...host('darwin', 'arm64')])
		const lock = await npm(cwd, ['install', '--package-lock-only', ...host('darwin', 'arm64')])
		return first || lock || npm(cwd, ['ci', ...alpine])
	},
}

mkdirSync(join(work, 'contracts'))
writeFileSync(join(work, 'contracts/Dep.sol'), 'contract Dep {}')
const probe = join(work, 'probe.cjs')
writeFileSync(
	probe,
	`const [,, project, name, entry] = process.argv
const { createRequire } = require('node:module')
try {
	const engine = createRequire(project + '/')(name)
	engine.moduleFactoryJs(entry, 'import "./Dep.sol";').then(
		(graph) => console.log(JSON.stringify({ works: Object.keys(graph).length === 2, engine: engine.engine?.kind ?? 'native' })),
		(error) => console.log(JSON.stringify({ works: false, error: error.message })))
} catch (error) {
	const last = Array.isArray(error.cause) ? error.cause.at(-1) : error
	console.log(JSON.stringify({ works: false, error: String(last?.message ?? error.message).split('\\n')[0] }))
}`,
)
const [command, ...prefix] = options.runner.split(' ')
const check = (project, name) => {
	const args = [...prefix, probe, project, name, join(work, 'contracts/Main.sol')].map(inside)
	const { stdout, stderr } = spawnSync(command, args, { encoding: 'utf8' })
	return JSON.parse(stdout.trim().split('\n').at(-1) || JSON.stringify({ works: false, error: stderr.slice(0, 200) }))
}

const rows = []
const trial = async (scenario, design, name, version, install) => {
	const project = join(work, 'projects', String(rows.length))
	mkdirSync(project, { recursive: true })
	writeJson(join(project, 'package.json'), { private: true, dependencies: { [name]: version } })
	const npmExit = await install(project)
	const scope = join(project, 'node_modules', dirname(name))
	const installed = existsSync(scope) ? readdirSync(scope) : []
	rows.push({ scenario, design, npmExit, installed, ...check(project, name) })
	console.log(JSON.stringify(rows.at(-1)))
}
for (const [scenario, install] of Object.entries(scenarios)) {
	await trial(scenario, 'today', manifest.name, manifest.version, install)
	await trial(scenario, 'fat', '@tevm-experiments/current-stack', '0.0.0', install)
	await trial(scenario, 'single', '@tevm-experiments/sol-imports', '0.0.0', install)
}
if (options.published) {
	for (const version of ['0.1.0', '1.0.0-next.148', '1.0.0-rc.151']) {
		const install = (cwd) => npm(cwd, ['install', ...alpine], 'https://registry.npmjs.org')
		await trial('npm install on Alpine arm64, from npmjs.org', `published ${version}`, manifest.name, version, install)
	}
}
server.close()
console.log(JSON.stringify({ tarballBytes: sizes }))
for (const design of new Set(rows.map((row) => row.design))) {
	const own = rows.filter((row) => row.design === design)
	console.log(`${design}: ${own.filter(({ works }) => works).length} of ${own.length} work`)
}
