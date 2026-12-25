/**
 * What `npm install` followed by `require` does on glibc Linux arm64, for:
 *
 * - published: the versions of @tevm/runtime-rs on npm today
 * - native:    the same crate published correctly, with a real arm64 binary and exact
 *              optionalDependencies, served from a registry on 127.0.0.1 (nothing is published)
 * - resolved:  this experiment, which has no platform package
 *
 *   ARM64_NODE="qemu-aarch64-static -L <arm64 root> <arm64 node>"   omit on an arm64 host
 *   ARM64_BINDING=<tevm_runtime_rs.linux-arm64-gnu.node>  RUNTIME_RS=<repo>/packages/runtime-rs
 */
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtimeRs = path.resolve(process.env['RUNTIME_RS'] ?? path.join(root, '../../packages/runtime-rs'))
const [node, ...nodePrefix] = (process.env['ARM64_NODE'] ?? process.execPath).split(' ')
const binding = path.resolve(process.env['ARM64_BINDING'] ?? '')
mkdirSync(path.join(root, 'output'), { recursive: true })
const workspace = mkdtempSync(path.join(root, 'output', 'install-'))
const cache = path.join(workspace, 'npm-cache')

const arm64 = (args, cwd) => spawnSync(node, [...nodePrefix, ...args], { cwd, encoding: 'utf8' })
const probe = arm64([
	'-p',
	'[process.platform, process.arch, process.version, process.report.getReport().header.glibcVersionRuntime].join(" ")',
])
if (!probe.stdout?.startsWith('linux arm64'))
	throw new Error(`ARM64_NODE is not arm64 Linux Node: ${probe.stdout}${probe.stderr}`)
console.log(
	`Consumer runtime: ${probe.stdout.trim()}${process.arch === 'arm64' ? '' : ` (emulated on ${process.arch})`}`,
)

// --- Packages for the local registry --------------------------------------------------------------

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const staged = path.join(workspace, 'packages')
const stage = (manifest, files) => {
	const directory = path.join(staged, manifest.name.replace('/', '__'))
	mkdirSync(directory, { recursive: true })
	writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest))
	for (const [name, source] of Object.entries(files)) copyFileSync(source, path.join(directory, name))
	return { directory, manifest }
}
const platforms = readdirSync(path.join(runtimeRs, 'npm')).map((name) => {
	const manifest = readJson(path.join(runtimeRs, 'npm', name, 'package.json'))
	// Only the arm64 glibc binary is real. The others exist so that npm has something to select from.
	return stage(manifest, { [manifest.main]: name === 'linux-arm64-gnu' ? binding : path.join(runtimeRs, 'README.md') })
})
const parent = readJson(path.join(runtimeRs, 'package.json'))
parent.optionalDependencies = Object.fromEntries(platforms.map(({ manifest }) => [manifest.name, manifest.version]))
delete parent.devDependencies
delete parent.scripts
const own = readJson(path.join(root, 'package.json'))
const packages = [
	...platforms,
	stage(parent, { 'index.js': path.join(runtimeRs, 'index.js'), 'index.d.ts': path.join(runtimeRs, 'index.d.ts') }),
	stage(
		{ name: own.name, version: own.version, main: 'index.cjs', types: 'index.d.ts' },
		{ 'index.cjs': path.join(root, 'src/index.cjs'), 'index.d.ts': path.join(root, 'src/index.d.ts') },
	),
]

const documents = new Map()
const server = createServer((request, response) => {
	const body = documents.get(decodeURIComponent(request.url))
	response.writeHead(body ? 200 : 404).end(body ?? '{}')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const registry = `http://127.0.0.1:${server.address().port}/`
const sizes = {}
for (const { directory, manifest } of packages) {
	const args = ['pack', '--ignore-scripts', '--json', '--cache', cache, '--pack-destination', directory, directory]
	const [{ filename, size, unpackedSize }] = JSON.parse((await run('npm', args)).stdout)
	const tarball = readFileSync(path.join(directory, filename))
	const url = `/${manifest.name}/-/${filename}`
	documents.set(url, tarball)
	const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`
	const version = { ...manifest, dist: { tarball: `${registry}${url.slice(1)}`, integrity } }
	documents.set(
		`/${manifest.name}`,
		JSON.stringify({
			name: manifest.name,
			'dist-tags': { latest: manifest.version },
			versions: { [manifest.version]: version },
		}),
	)
	sizes[manifest.name] = { size, unpackedSize }
}

// --- Scenarios ------------------------------------------------------------------------------------

const LINUX = ['--os=linux', '--cpu=arm64', '--libc=glibc']
const MAC = ['--os=darwin', '--cpu=arm64']
const install = async (label, specifier, flags, options = {}) => {
	const directory = path.join(workspace, label)
	mkdirSync(directory)
	const manifest = {
		name: 'consumer',
		version: '0.0.0',
		private: true,
		...(options.lock ? { dependencies: options.lock.dependencies } : {}),
	}
	writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest))
	if (options.lock)
		copyFileSync(path.join(options.lock.directory, 'package-lock.json'), path.join(directory, 'package-lock.json'))
	const target = options.lock ? ['ci'] : ['install', specifier, '--save-exact']
	const args = [...target, ...flags, '--ignore-scripts', '--no-audit', '--no-fund', '--cache', cache]
	if (!options.public) args.push('--registry', registry)
	try {
		await run('npm', args, { cwd: directory })
	} catch (error) {
		return { directory, failure: `npm: ${/code (\w+)/.exec(error.stderr)?.[1] ?? error.message}` }
	}
	return { directory, dependencies: readJson(path.join(directory, 'package.json')).dependencies }
}

const CONTRACT = {
	Counter: {
		abi: [
			{
				type: 'function',
				name: 'count',
				inputs: [],
				outputs: [{ name: '', type: 'uint256' }],
				stateMutability: 'view',
			},
		],
	},
}
const consume = ({ directory, failure }, name, nodeFlags = []) => {
	if (failure) return failure
	const script = `const { generateRuntimeJs } = require(${JSON.stringify(name)})
const source = generateRuntimeJs(${JSON.stringify(JSON.stringify(CONTRACT))}, 'dts', false, '@tevm/contract')
if (!source.includes('function count() view returns (uint256)')) throw new Error('unexpected output')`
	writeFileSync(path.join(directory, 'use.cjs'), script)
	const { status, stderr } = arm64([...nodeFlags, 'use.cjs'], directory)
	if (status === 0) return 'works'
	const cause = [...stderr.matchAll(/(?:code: '(\w+)'|Error: ([^\n]+))/g)].map((match) => match[1] ?? match[2])
	return `FAILS: ${Array.from(new Set(cause)).slice(0, 2).join('; ').slice(0, 110)}`
}

const table = {}
for (const tag of ['latest', 'next', 'rc']) {
	const project = await install(`published-${tag}`, `@tevm/runtime-rs@${tag}`, LINUX, { public: true })
	table[`published @${tag}, clean install`] = { result: consume(project, '@tevm/runtime-rs') }
}
const NO_ADDONS = ['--no-addons']
const PERMISSION = ['--permission', '--allow-fs-read=*']
for (const [label, name] of [
	['native', parent.name],
	['resolved', own.name],
]) {
	const clean = await install(`${label}-linux`, name, LINUX)
	const mac = await install(`${label}-mac`, name, MAC)
	const outcomes = {
		'clean install': consume(clean, name),
		'node_modules mounted from an Apple Silicon host': consume(mac, name),
		'npm ci from a lockfile written on that host': consume(
			await install(`${label}-ci`, name, LINUX, { lock: mac }),
			name,
		),
		'npm install --omit=optional': consume(await install(`${label}-omit`, name, [...LINUX, '--omit=optional']), name),
		'node --no-addons': consume(clean, name, NO_ADDONS),
		'node --permission': consume(clean, name, PERMISSION),
	}
	for (const [scenario, result] of Object.entries(outcomes)) table[`${label}: ${scenario}`] = { result }
}
server.close()
console.table(table)
const bytes = (name) => `${sizes[name].size} B packed, ${sizes[name].unpackedSize} B unpacked`
console.log(
	`native arm64 package: ${bytes('@tevm/runtime-rs-linux-arm64-gnu')}\nresolved package:     ${bytes(own.name)}`,
)
