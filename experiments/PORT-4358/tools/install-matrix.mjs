// Installs each variant the way an Intel Mac would and then uses it.
//
//   node tools/install-matrix.mjs --release <dir> [--universal <file.node>] [--json out.json]
//
// --release is a copy of packages/resolutions-rs after the project's own `napi pre-publish` step,
// with a binary in each npm/<platform> directory. Published versions come from registry.npmjs.org.
// Every cell is a real `npm install` into an empty directory. Nothing is published: the unpublished
// variants are served to npm from a registry on 127.0.0.1 that lives as long as this script.

import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const run = promisify(execFile)
const { values: options } = parseArgs({
	options: { json: { type: 'string' }, release: { type: 'string' }, universal: { type: 'string' } },
})
const here = fileURLToPath(new URL('.', import.meta.url))
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-install-')))
const cache = path.join(root, 'npm-cache')
const PACKAGE = '@tevm/resolutions-rs'

const readManifest = (directory) => JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))

// Packs a copy of `directory`, optionally with an edited manifest and extra files.
const pack = (directory, edit = (manifest) => manifest, extra = {}) => {
	const stage = fs.mkdtempSync(path.join(root, 'stage-'))
	const manifest = edit(readManifest(directory))
	// The release step already ran, and it would try to run again.
	delete manifest.scripts
	for (const name of manifest.files) {
		const source = extra[name] ?? path.join(directory, name)
		if (fs.existsSync(source)) fs.cpSync(source, path.join(stage, name), { recursive: true })
	}
	fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest))
	const [{ filename }] = JSON.parse(
		execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--cache', cache], { cwd: stage, encoding: 'utf8' }),
	)
	return { manifest, bytes: fs.readFileSync(path.join(stage, filename)) }
}

const serve = async (packages) => {
	const server = http.createServer((request, response) => {
		const name = decodeURIComponent(request.url.slice(1))
		const tarball = packages.find(({ manifest }) => name === `tarball/${manifest.name}`)
		if (tarball) return response.end(tarball.bytes)
		const found = packages.find(({ manifest }) => name === manifest.name)
		if (!found) return response.writeHead(404).end('{}')
		const { name: id, version } = found.manifest
		const dist = {
			tarball: `http://127.0.0.1:${server.address().port}/tarball/${encodeURIComponent(id)}`,
			integrity: `sha512-${createHash('sha512').update(found.bytes).digest('base64')}`,
		}
		response.setHeader('content-type', 'application/json')
		response.end(
			JSON.stringify({
				name: id,
				'dist-tags': { latest: version },
				versions: { [version]: { ...found.manifest, dist } },
			}),
		)
	})
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
	return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

const createVariants = () => {
	const variants = [
		{ name: 'published 0.1.0 (latest)', spec: `${PACKAGE}@0.1.0` },
		{ name: 'published 1.0.0-rc.151 (rc)', spec: `${PACKAGE}@1.0.0-rc.151` },
		// What a user gets who also installs the platform package by hand.
		{
			name: 'published rc.151 + darwin-x64 by hand',
			spec: `${PACKAGE}@1.0.0-rc.151`,
			platformPackage: [`${PACKAGE}-darwin-x64`, '1.0.0-rc.151'],
		},
	]
	if (options.release) {
		const platforms = fs
			.readdirSync(path.join(options.release, 'npm'))
			.map((name) => path.join(options.release, 'npm', name))
		variants.push({
			name: 'next release, as main prepares it',
			spec: PACKAGE,
			packages: [pack(options.release), ...platforms.map((directory) => pack(directory))],
		})
		if (options.universal) {
			const binary = 'tevm_resolutions_rs.darwin-universal.node'
			const universal = pack(
				path.join(options.release, 'npm/darwin-x64'),
				({ cpu, ...manifest }) => ({ ...manifest, name: `${PACKAGE}-darwin-universal`, main: binary, files: [binary] }),
				{ [binary]: path.resolve(options.universal) },
			)
			const main = pack(options.release, (manifest) => ({
				...manifest,
				optionalDependencies: { [`${PACKAGE}-darwin-universal`]: manifest.version },
			}))
			variants.push({ name: 'next release with a universal binary', spec: PACKAGE, packages: [main, universal] })
		}
	}
	const candidate = pack(path.join(here, '..'), ({ private: _, ...manifest }) => ({
		...manifest,
		name: PACKAGE,
		version: '1.0.0',
	}))
	return [...variants, { name: 'candidate', spec: PACKAGE, packages: [candidate] }]
}

const SCENARIOS = [
	{ name: 'Intel Mac', install: ['darwin', 'x64'], arch: 'x64' },
	{ name: 'installed by arm64 Node, run by x64 Node (Rosetta)', install: ['darwin', 'arm64'], arch: 'x64' },
	{ name: 'installed on Intel, run on Apple Silicon', install: ['darwin', 'x64'], arch: 'arm64' },
	{ name: 'installed in a Linux container, run on an Intel Mac', install: ['linux', 'x64'], arch: 'x64' },
	{ name: 'Intel Mac, --omit=optional', install: ['darwin', 'x64'], arch: 'x64', flags: ['--omit=optional'] },
]

const CONSUMER = `
globalThis.asMacReady.then(async () => {
	const { moduleFactoryJs } = require('${PACKAGE}')
	const root = __dirname + '/contracts/'
	const graph = await moduleFactoryJs(root + 'Token.sol', require('fs').readFileSync(root + 'Token.sol', 'utf8'))
	console.log(Object.keys(graph).length === 3 ? 'RAN' : 'WRONG GRAPH')
}).catch((error) => {
	if (error.code === 'NATIVE_NOT_RUN') return console.log('LOADABLE')
	const causes = [error, ...(Array.isArray(error.cause) ? error.cause : [])].map((cause) => cause.message.split('\\n')[0])
	// The loader's own message says nothing, so report the most specific cause.
	console.log('FAILS: ' + (causes.find((text) => text.includes('dlopen')) ?? causes.at(-1)).replaceAll(__dirname + '/', ''))
})
`

const tryVariant = async (variant, scenario, registry) => {
	const directory = fs.mkdtempSync(path.join(root, 'app-'))
	// npm applies --os and --cpu to optional dependencies only.
	const optionalDependencies = variant.platformPackage ? Object.fromEntries([variant.platformPackage]) : undefined
	fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ private: true, optionalDependencies }))
	fs.mkdirSync(path.join(directory, 'contracts'))
	fs.writeFileSync(path.join(directory, 'contracts/Base.sol'), 'contract Base {}')
	fs.writeFileSync(path.join(directory, 'contracts/Ownable.sol'), 'import "./Base.sol"; contract Ownable is Base {}')
	fs.writeFileSync(path.join(directory, 'contracts/Token.sol'), 'import "./Ownable.sol"; contract Token is Ownable {}')
	fs.writeFileSync(path.join(directory, 'use.cjs'), CONSUMER)
	const [system, cpu] = scenario.install
	const flags = ['--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier', '--cache', cache]
	const target = [`--os=${system}`, `--cpu=${cpu}`, '--registry', registry]
	try {
		await run('npm', ['install', variant.spec, ...target, ...flags, ...(scenario.flags ?? [])], { cwd: directory })
	} catch (error) {
		return `INSTALL FAILS: ${/code (\w+)/.exec(error.stderr)?.[1] ?? error.message}`
	}
	const { stdout } = await run(process.execPath, ['-r', path.join(here, 'as-mac.cjs'), 'use.cjs'], {
		cwd: directory,
		env: { ...process.env, PORT_4358_ARCH: scenario.arch },
	})
	return stdout.trim()
}

const results = []
for (const variant of createVariants()) {
	const local = variant.packages && (await serve(variant.packages))
	const cells = {}
	for (const scenario of SCENARIOS) {
		cells[scenario.name] = await tryVariant(variant, scenario, local ? local.url : 'https://registry.npmjs.org')
	}
	local?.close()
	const kilobytes =
		variant.packages && Math.round(variant.packages.reduce((sum, { bytes }) => sum + bytes.length, 0) / 1024)
	results.push({ variant: variant.name, packages: variant.packages?.length, packedKilobytes: kilobytes, cells })
	console.log(`\n${variant.name}`)
	for (const [scenario, outcome] of Object.entries(cells)) console.log(`  ${scenario.padEnd(54)}${outcome}`)
}
console.log('\nRAN: built the graph. LOADABLE: the right Mach-O binary was found; macOS itself was not tested.')
if (options.json) fs.writeFileSync(options.json, `${JSON.stringify(results, null, '\t')}\n`)
