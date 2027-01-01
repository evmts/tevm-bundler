#!/usr/bin/env node
// What does an arm64 glibc machine get from each common way of filling node_modules?
// Packages come from a registry on 127.0.0.1. Nothing is published anywhere.
//   node matrix/install.mjs --binary linux-arm64-gnu=FILE.node [--binary linux-x64-gnu=FILE.node]
//     [--improved linux-arm64-gnu=FILE.node ...] [--run "qemu-aarch64 -L ROOT NODE"]
// `--run` is the command that starts arm64 glibc Node. Without it, this machine must be one.
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const { values } = parseArgs({
	options: {
		binary: { type: 'string', multiple: true, default: [] },
		improved: { type: 'string', multiple: true, default: [] },
		run: { type: 'string', default: process.execPath },
	},
})
const here = fileURLToPath(new URL('..', import.meta.url))
const crate = fileURLToPath(new URL('../../../packages/resolutions-rs', import.meta.url))
const work = mkdtempSync(path.join(tmpdir(), 'solgraph-install-'))
const run = promisify(execFile)
const npm = (cwd, ...args) => run('npm', args, { cwd, encoding: 'utf8', timeout: 180000 })
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

// ------------------------------------------------------------------ packages

const tarballs = path.join(work, 'tarballs')
mkdirSync(tarballs)
const documents = new Map()
const publishLocally = (directory) => {
	const [packed] = JSON.parse(
		execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', tarballs], {
			cwd: directory,
			encoding: 'utf8',
		}),
	)
	const { scripts, devDependencies, ...manifest } = readJson(path.join(directory, 'package.json'))
	documents.set(manifest.name, { manifest, packed })
	return packed
}
const parse = (entries) => new Map(entries.map((entry) => entry.split('=')))
const binaries = parse(values.binary)
const release = path.join(work, 'release')
cpSync(crate, release, { recursive: true, filter: (from) => !/\/(target|node_modules|src)$/.test(from) })
const optionalDependencies = {}
const sizes = []
for (const platform of readdirSync(path.join(release, 'npm'))) {
	const directory = path.join(release, 'npm', platform)
	const manifest = readJson(path.join(directory, 'package.json'))
	optionalDependencies[manifest.name] = manifest.version
	const file = path.join(directory, manifest.main)
	if (binaries.has(platform)) cpSync(binaries.get(platform), file)
	else writeFileSync(file, `placeholder: ${platform} was not built for this comparison\n`)
	const packed = publishLocally(directory)
	if (binaries.has(platform)) sizes.push([manifest.name, packed])
}
// `napi pre-publish` adds exactly this field in release.yml.
const parent = readJson(path.join(release, 'package.json'))
delete parent.scripts
writeJson(path.join(release, 'package.json'), { ...parent, optionalDependencies })
sizes.push([parent.name, publishLocally(release)])
// The same packaging with a smaller Rust core and a JavaScript fallback.
const improvedBinaries = parse(values.improved)
const improved = '@tevm-experiments/port-4361-current-stack'
if (improvedBinaries.size > 0) {
	const optional = {}
	for (const platform of ['linux-arm64-gnu', 'linux-arm64-musl', 'linux-x64-gnu', 'darwin-arm64']) {
		const [os, cpu, abi] = platform.split('-')
		const directory = path.join(work, 'improved', platform)
		mkdirSync(directory, { recursive: true })
		const libc = abi && { libc: [abi === 'gnu' ? 'glibc' : 'musl'] }
		writeJson(path.join(directory, 'package.json'), {
			name: `${improved}-${platform}`,
			version: '0.0.0',
			main: 'core.node',
			os: [os],
			cpu: [cpu],
			...libc,
		})
		if (improvedBinaries.has(platform)) cpSync(improvedBinaries.get(platform), path.join(directory, 'core.node'))
		else writeFileSync(path.join(directory, 'core.node'), 'placeholder\n')
		optional[`${improved}-${platform}`] = '0.0.0'
		const packed = publishLocally(directory)
		if (improvedBinaries.has(platform)) sizes.push([`${improved}-${platform}`, packed])
	}
	const directory = path.join(work, 'improved/parent')
	mkdirSync(directory)
	for (const file of ['current-stack/index.js', 'graph.js'])
		cpSync(path.join(here, file), path.join(directory, path.basename(file)))
	writeJson(path.join(directory, 'package.json'), {
		name: improved,
		version: '0.0.0',
		main: 'index.js',
		optionalDependencies: optional,
	})
	sizes.push([improved, publishLocally(directory)])
}
const candidate = readJson(path.join(here, 'package.json')).name
sizes.push([candidate, publishLocally(here)])

const server = createServer((request, response) => {
	const url = decodeURIComponent(request.url)
	if (url.startsWith('/tarballs/')) return response.end(readFileSync(path.join(tarballs, path.basename(url))))
	const found = documents.get(url.slice(1))
	if (!found) return response.writeHead(404).end('{}')
	const { manifest, packed } = found
	const dist = { tarball: `${origin}/tarballs/${packed.filename}`, shasum: packed.shasum, integrity: packed.integrity }
	response.setHeader('content-type', 'application/json')
	return response.end(
		JSON.stringify({
			name: manifest.name,
			'dist-tags': { latest: manifest.version },
			versions: { [manifest.version]: { ...manifest, dist } },
		}),
	)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

// ----------------------------------------------------------------- scenarios

const platform = (os, cpu, libc) => ['--os', os, '--cpu', cpu, ...(libc ? ['--libc', libc] : [])]
const arm64 = platform('linux', 'arm64', 'glibc')
let counter = 0
const project = (name, from) => {
	const directory = path.join(work, `app-${counter++}`)
	mkdirSync(directory)
	writeJson(path.join(directory, 'package.json'), {
		name: 'app',
		version: '1.0.0',
		private: true,
		dependencies: { [name]: '*' },
	})
	writeFileSync(
		path.join(directory, '.npmrc'),
		`@tevm:registry=${origin}\n@tevm-experiments:registry=${origin}\naudit=false\nfund=false\nupdate-notifier=false\n`,
	)
	for (const file of from?.files ?? [])
		cpSync(path.join(from.directory, file), path.join(directory, file), { recursive: true })
	return directory
}
const installed = async (name, ...args) => {
	const directory = project(name)
	await npm(directory, 'install', '--ignore-scripts', ...args)
	return directory
}
const scenarios = {
	'npm install on the arm64 machine': (name) => installed(name, ...arm64),
	'node_modules from an Apple silicon Mac, used in a Linux container': (name) =>
		installed(name, ...platform('darwin', 'arm64')),
	'node_modules from an Alpine arm64 build stage': (name) => installed(name, ...platform('linux', 'arm64', 'musl')),
	'node_modules from an x64 CI runner, deployed to Graviton': (name) =>
		installed(name, ...platform('linux', 'x64', 'glibc')),
	'npm install --omit=optional': (name) => installed(name, ...arm64, '--omit=optional'),
	'npm ci with a lockfile rebuilt on a Mac from existing node_modules': async (name) => {
		const mac = await installed(name, ...platform('darwin', 'arm64'))
		const rebuilt = project(name, { directory: mac, files: ['node_modules'] })
		const hidden = path.join(rebuilt, 'node_modules/.package-lock.json')
		if (existsSync(hidden)) writeFileSync(hidden, '')
		await npm(rebuilt, 'install', '--ignore-scripts', ...platform('darwin', 'arm64'))
		const ci = project(name, { directory: rebuilt, files: ['package-lock.json'] })
		await npm(ci, 'ci', '--ignore-scripts', ...arm64)
		return ci
	},
}
const probe = path.join(work, 'probe.cjs')
writeFileSync(
	probe,
	`const [, , name, entry] = process.argv
const { createRequire } = require('node:module')
const code = require('node:fs').readFileSync(entry, 'utf8')
;(async () => {
	const library = createRequire(process.cwd() + '/')(name)
	const graph = await library.moduleFactoryJs(entry, code, [], [])
	console.log('works, ' + Object.keys(graph).length + ' modules, ' + (library.backend?.name ?? 'native'))
})().catch((error) => console.log('FAILS: ' + error.message))
`,
)
const entry = path.join(work, 'A.sol')
writeFileSync(entry, 'pragma solidity ^0.8.20;\nimport "./B.sol";\n')
writeFileSync(path.join(work, 'B.sol'), 'pragma solidity ^0.8.20;\ncontract B {}\n')

const [command, ...prefix] = values.run.split(' ')
const rows = []
for (const [scenario, prepare] of Object.entries(scenarios)) {
	for (const [label, name] of [
		['today', parent.name],
		['improved', improved],
		['candidate', candidate],
	]) {
		if (!documents.has(name)) continue
		let result
		try {
			const directory = await prepare(name)
			result = (await run(command, [...prefix, probe, name, entry], { cwd: directory, encoding: 'utf8' })).stdout.trim()
		} catch (error) {
			result = `install error: ${error.stderr?.split('\n').slice(0, 2).join(' ') ?? error.message}`
		}
		rows.push({ scenario, design: label, result })
		console.log(`${scenario} | ${label} | ${result}`)
	}
}
server.close()
for (const [name, { size, unpackedSize }] of sizes)
	console.log(`size | ${name} | ${size} packed | ${unpackedSize} unpacked`)
if (rows.some(({ design, result }) => design === 'candidate' && !result.endsWith('native'))) process.exitCode = 1
