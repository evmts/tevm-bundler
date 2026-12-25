// Installs `@tevm/resolutions-rs` with npm as a FreeBSD machine would, from a
// registry on this machine, and then loads it.
//
// npm selects the platform package from `--os` and `--cpu`, so that part is real
// on any host. The load step overrides `process.platform` for the loader. The
// WebAssembly bytes and the host code are the ones that FreeBSD would run.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildPackages } from '../build.mjs'
import { syntheticProject } from '../corpus.mjs'
import { digest, EXPECTED, MODULES } from '../freebsd-check.mjs'

const main = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/resolutions-rs')
const scratch = mkdtempSync(join(tmpdir(), 'port-4359-npm-'))
const cache = join(scratch, 'cache')
const registries = {}
const servers = []
let portable

/** Packs directories with npm and serves them as a read-only registry. */
const serve = async (directories) => {
	const output = mkdtempSync(join(scratch, 'packs-'))
	const packages = new Map()
	for (const directory of directories) {
		const [pack] = JSON.parse(
			execFileSync(
				'npm',
				['pack', '--json', '--ignore-scripts', '--cache', cache, '--pack-destination', output, directory],
				{
					stdio: ['ignore', 'pipe', 'ignore'],
				},
			),
		)
		const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
		packages.set(pack.name, { manifest, pack, archive: join(output, basename(pack.filename)) })
	}
	const server = createServer((request, response) => {
		const [name, file] = decodeURIComponent(request.url).slice(1).split('/-/')
		const found = packages.get(name)
		if (!found) return response.writeHead(404).end('{}')
		if (file) return response.end(readFileSync(found.archive))
		const { version } = found.manifest
		const dist = { integrity: found.pack.integrity, tarball: `http://${request.headers.host}/${name}/-/package.tgz` }
		const packument = { name, 'dist-tags': { latest: version }, versions: { [version]: { ...found.manifest, dist } } }
		return response.setHeader('content-type', 'application/json').end(JSON.stringify(packument))
	})
	await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
	servers.push(server)
	return `http://127.0.0.1:${server.address().port}/`
}

/** Runs `npm install` for one platform and returns what the loader then does. */
const installFor = async (registry, os, cpu) => {
	const project = mkdtempSync(join(scratch, 'project-'))
	writeFileSync(join(project, 'package.json'), '{"private":true}')
	const flags = ['--ignore-scripts', '--no-audit', '--no-fund', '--cache', cache, '--registry', registry]
	await promisify(execFile)('npm', ['install', ...flags, `--os=${os}`, `--cpu=${cpu}`, '@tevm/resolutions-rs'], {
		cwd: project,
		env: { ...process.env, no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1' },
	})
	const script = `
		Object.defineProperty(process, 'platform', { value: ${JSON.stringify(os)} })
		Object.defineProperty(process, 'arch', { value: ${JSON.stringify(cpu)} })
		require('@tevm/resolutions-rs').resolveImportsJs('/p/A.sol', 'import "../B.sol";')
			.then(([{ absolute }]) => console.log(absolute))`
	const platform = existsSync(join(project, `node_modules/@tevm/resolutions-rs-${os}-${cpu}`))
	try {
		const { stdout } = await promisify(execFile)(process.execPath, ['-e', script], { cwd: project })
		return { platform, output: stdout.trim() }
	} catch ({ stderr }) {
		return { platform, output: /Failed to load native binding/.exec(stderr)?.[0] ?? stderr }
	}
}

before(async () => {
	portable = buildPackages(join(scratch, 'dist'))
	const root = (directory, names) => {
		const manifest = JSON.parse(readFileSync(join(main, 'package.json'), 'utf8'))
		manifest.optionalDependencies = Object.fromEntries(names.map((name) => [name, manifest.version]))
		mkdirSync(directory)
		cpSync(join(main, 'index.js'), join(directory, 'index.js'))
		writeFileSync(join(directory, 'package.json'), JSON.stringify(manifest))
		return directory
	}
	const x64 = '@tevm/resolutions-rs-freebsd-x64'
	// The shape of the versions on npm today: a manifest that names a missing addon.
	registries.empty = await serve([root(join(scratch, 'root-empty'), [x64]), join(main, 'npm/freebsd-x64')])
	const both = [x64, '@tevm/resolutions-rs-freebsd-arm64']
	registries.portable = await serve([root(join(scratch, 'root-portable'), both), ...portable])
})
after(() => {
	for (const server of servers) server.close()
})

test('a wrapper without its addon installs but does not load', async () => {
	assert.deepEqual(await installFor(registries.empty, 'freebsd', 'x64'), {
		platform: true,
		output: 'Failed to load native binding',
	})
})

test('the portable wrapper installs and resolves for both FreeBSD CPUs', async () => {
	for (const cpu of ['x64', 'arm64']) {
		assert.deepEqual(await installFor(registries.portable, 'freebsd', cpu), { platform: true, output: '/B.sol' }, cpu)
	}
})

test('npm does not install the FreeBSD wrapper on another platform', async () => {
	const { platform, output } = await installFor(registries.portable, 'openbsd', 'x64')
	assert.deepEqual({ platform, output }, { platform: false, output: 'Failed to load native binding' })
})

test('the packages for both CPUs hold the same portable files', () => {
	for (const file of ['core.wasm', 'index.cjs']) {
		assert.deepEqual(...portable.map((directory) => readFileSync(join(directory, file))))
	}
	const module = new WebAssembly.Module(readFileSync(join(portable[0], 'core.wasm')))
	assert.deepEqual(WebAssembly.Module.imports(module), [])
})

test('the recorded digest is the output of the Rust addon', { skip: !process.env.ORIGINAL_ADDON }, async () => {
	const root = mkdtempSync(join(scratch, 'graph-'))
	const { file, code } = syntheticProject(root, MODULES, 2000)
	const original = createRequire(import.meta.url)(process.env.ORIGINAL_ADDON)
	assert.equal(digest(await original.moduleFactoryJs(file, code, [], []), root), EXPECTED)
})
