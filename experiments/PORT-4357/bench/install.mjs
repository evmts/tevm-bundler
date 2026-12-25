// Installs both designs with npm and tries to use the result in each situation a Mac user meets.
// The platform packages come from a registry on 127.0.0.1, because their 1.0.0 is not published.
//
//   node bench/install.mjs --packages <packages/resolutions-rs>
//                          --darwin-arm64 <file.node> --linux-x64 <file.node> [--work <dir>]
//
// `install` is measured for real. `load` runs in a real Node process of this machine. Where the
// situation needs another platform, only process.platform and process.arch are changed, so the
// loader takes that branch but no Mac code runs.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
	options: {
		packages: { type: 'string' },
		'darwin-arm64': { type: 'string' },
		'linux-x64': { type: 'string' },
		work: { type: 'string' },
	},
})
const work = fs.mkdtempSync(path.join(args.work ?? os.tmpdir(), 'install-'))
const env = { ...process.env, npm_config_cache: path.join(work, 'npm-cache'), npm_config_update_notifier: 'false' }
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const native = '@tevm/resolutions-rs'
const portable = 'port-4357-portable-resolutions'

/** Copies a package, adds files and packs it the way `npm publish` does. */
function pack(source, change, extra = {}) {
	const dir = fs.mkdtempSync(path.join(work, 'pack-'))
	fs.cpSync(source, dir, { recursive: true, filter: (file) => !/\/(?:target|node_modules|npm|test|bench)$/.test(file) })
	for (const [name, from] of Object.entries(extra)) fs.copyFileSync(from, path.join(dir, name))
	const manifest = readJson(path.join(dir, 'package.json'))
	change(manifest)
	fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
	const [{ filename, size, unpackedSize }] = JSON.parse(
		execFileSync('npm', ['pack', '--json', '--ignore-scripts'], {
			cwd: dir,
			env,
			stdio: ['ignore', 'pipe', 'ignore'],
		}).toString(),
	)
	return { manifest, tarball: fs.readFileSync(path.join(dir, filename)), size, unpackedSize }
}

const platforms = { 'darwin-arm64': args['darwin-arm64'], 'linux-x64-gnu': args['linux-x64'] }
const published = new Map()
for (const [platform, binary] of Object.entries(platforms)) {
	const packed = pack(path.join(args.packages, 'npm', platform), () => {}, {
		[`tevm_resolutions_rs.${platform}.node`]: binary,
	})
	published.set(packed.manifest.name, packed)
}
// `napi pre-publish` adds the platform packages at release time in the same way.
const optionalDependencies = Object.fromEntries(
	Object.keys(platforms).map((platform) => [`${native}-${platform}`, '1.0.0']),
)
published.set(
	native,
	pack(args.packages, (manifest) => Object.assign(manifest, { optionalDependencies })),
)
published.set(
	portable,
	pack(fileURLToPath(new URL('..', import.meta.url)), (manifest) => delete manifest.private),
)

const server = http.createServer((request, response) => {
	const [name, file] = decodeURIComponent(request.url.slice(1)).split('/-/')
	const found = published.get(name)
	if (!found) return response.writeHead(404).end('{}')
	if (file) return response.end(found.tarball)
	const { manifest, tarball } = found
	const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`
	const dist = { integrity, tarball: `http://${request.headers.host}/${name}/-/package.tgz` }
	const versions = { [manifest.version]: { ...manifest, dist } }
	response.end(JSON.stringify({ name, 'dist-tags': { latest: manifest.version }, versions }))
})
await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
const registry = `http://127.0.0.1:${server.address().port}`

/** Runs without blocking, since the registry lives in this process. */
const run = (command, options, cwd) =>
	new Promise((done) => {
		const child = spawn(command, options, { cwd, env })
		let output = ''
		child.stdout.on('data', (data) => (output += data))
		child.stderr.on('data', (data) => (output += data))
		child.on('close', (code) => done({ code, output }))
	})
const mac = ['--os=darwin', '--cpu=arm64']
const npm = async (dir, ...options) => {
	const { code, output } = await run(
		'npm',
		[...options, `--registry=${registry}`, '--ignore-scripts', '--no-audit', '--no-fund'],
		dir,
	)
	if (code !== 0) throw new Error(output)
}
const newProject = () => {
	const dir = fs.mkdtempSync(path.join(work, 'project-'))
	fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app","version":"1.0.0","private":true}')
	fs.writeFileSync(path.join(dir, 'A.sol'), 'contract A {}')
	return dir
}

const use = `
const [name, platform, arch] = process.argv.slice(1)
if (platform) {
	Object.defineProperty(process, 'platform', { value: platform })
	Object.defineProperty(process, 'arch', { value: arch })
}
const path = require('node:path')
Promise.resolve().then(async () => {
	const modules = await require(name).moduleFactoryJs(path.resolve('Main.sol'), 'import "./A.sol";')
	if (Object.keys(modules).length !== 2) throw new Error('wrong graph')
	console.log('works')
}).catch((error) => {
	const errors = Array.isArray(error.cause) ? error.cause : [error]
	const last = errors.at(-1)
	// Loading the Mach-O file is as far as another system can go.
	console.log(/invalid ELF header/.test(last.message) ? 'Mac binary found, not run' : 'fails: ' + (last.code ?? last.message))
})`

/** @type {Array<[string, (dir: string, name: string) => Promise<void>, string[]]>} */
const situations = [
	['Mac arm64, clean install', (dir, name) => npm(dir, 'install', name, ...mac), ['darwin', 'arm64']],
	[
		'Mac arm64, optional packages omitted',
		(dir, name) => npm(dir, 'install', name, ...mac, '--omit=optional'),
		['darwin', 'arm64'],
	],
	['Mac install, then x64 Node under Rosetta', (dir, name) => npm(dir, 'install', name, ...mac), ['darwin', 'x64']],
	['Mac install, mounted in a Linux x64 container', (dir, name) => npm(dir, 'install', name, ...mac), []],
	[
		'Lockfile written on a Mac, npm ci on Linux x64',
		async (dir, name) => {
			await npm(dir, 'install', name, ...mac)
			await npm(dir, 'ci')
		},
		[],
	],
]
const table = []
for (const [situation, install, platform] of situations) {
	const row = { situation }
	for (const [design, name] of Object.entries({ native, portable })) {
		const dir = newProject()
		await install(dir, name)
		row[design] = (await run(process.execPath, ['-e', use, name, ...platform], dir)).output.trim()
	}
	table.push(row)
}
server.close()

const sizes = Object.fromEntries(
	[...published].map(([name, { size, unpackedSize }]) => [name, { download: size, installed: unpackedSize }]),
)
console.log(
	JSON.stringify({ npm: execFileSync('npm', ['--version'], { env }).toString().trim(), sizes, table }, null, '\t'),
)
