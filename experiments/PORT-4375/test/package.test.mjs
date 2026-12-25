// The whole user task: install one tarball, bundle an app that imports `.sol`, run the bundle.
// Runs under the Node that starts it, so run it once with a musl Node and once with a glibc Node.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { assertStatic, pack } from '../npm/pack.mjs'
import { copyProject, newDirectory, packages, scratch, solcPath, tevmc, tevmcPath } from './helpers.mjs'

const libc = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'
const npm = process.env.PORT_NPM_CLI
const preload = process.execArgv.filter((_, i, all) => all[i] === '--require' || all[i - 1] === '--require')
const install = (directory, tarball) =>
	spawnSync(
		process.execPath,
		[...preload, npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--offline', tarball],
		{ cwd: directory, encoding: 'utf8' },
	)

test(`install, bundle and run on ${libc} Node ${process.version}`, async (t) => {
	// One reused folder: the two executables are 17 MB, and every run would leave another copy.
	const { tarball, size, unpackedSize } = pack({ tevmc: tevmcPath, solc: solcPath, out: join(scratch, 'pack') })
	t.diagnostic(`tarball ${(size / 1e6).toFixed(1)} MB, unpacked ${(unpackedSize / 1e6).toFixed(1)} MB`)

	const empty = newDirectory('install')
	writeFileSync(join(empty, 'package.json'), '{"private":true}')
	const { status, stderr } = install(empty, tarball)
	assert.equal(status, 0, stderr)
	const installed = join(empty, 'node_modules/tevmc-linux-x64-experiment')
	assert.match(execFileSync(join(empty, 'node_modules/.bin/tevmc'), ['--help'], { encoding: 'utf8' }), /tevmc gen/)

	const directory = copyProject('app')
	const esbuild = createRequire(join(directory, 'package.json'))('esbuild')
	const { esbuildPluginTevmc } = await import(pathToFileURL(join(installed, 'index.mjs')).href)
	const build = (outfile, plugin) =>
		esbuild.build({
			absWorkingDir: directory,
			entryPoints: ['app/main.mjs'],
			bundle: true,
			format: 'cjs',
			platform: 'node',
			outfile,
			plugins: [plugin],
			logLevel: 'silent',
		})
	await build('out/tevmc.cjs', esbuildPluginTevmc({ cwd: directory, solcVersion: '0.8.39', quiet: true }))
	const report = JSON.parse(execFileSync(process.execPath, ['out/tevmc.cjs'], { cwd: directory, encoding: 'utf8' }))
	assert.deepEqual(report.names, ['PilotBadge', 'HarborCouncil', 'TideLedger', 'HarborCredit', 'BerthVault'])
	assert.equal(report.mint.functionName, 'mintWhole')
	assert.ok(report.deployBytes.every((n) => n > 1000))

	// The original plugin, in the same directory, must produce the same bundle.
	const here = process.cwd()
	const { log, warn } = console
	try {
		process.chdir(directory)
		Object.assign(console, { log() {}, warn() {} })
		const { esbuildPluginTevm } = await import(pathToFileURL(`${packages}/esbuild/dist/index.js`).href)
		await build('out/original.cjs', esbuildPluginTevm({}))
	} finally {
		process.chdir(here)
		Object.assign(console, { log, warn })
	}
	assert.ok(readFileSync(join(directory, 'out/tevmc.cjs')).equals(readFileSync(join(directory, 'out/original.cjs'))))

	// With `tevmc gen` output beside the contracts, the build needs no compiler at all.
	const generated = copyProject('generated')
	assert.equal(tevmc(['gen', generated, '--quiet']).status, 0)
	await esbuild.build({
		absWorkingDir: generated,
		entryPoints: ['app/main.mjs'],
		bundle: true,
		format: 'cjs',
		platform: 'node',
		outfile: 'out/generated.cjs',
		plugins: [esbuildPluginTevmc({ cwd: generated, executable: '/nonexistent' })],
	})
	const fromGenerated = execFileSync(process.execPath, ['out/generated.cjs'], { cwd: generated, encoding: 'utf8' })
	assert.deepEqual(JSON.parse(fromGenerated).names, report.names)

	// A compile error must fail the build and carry solc's message.
	writeFileSync(join(directory, 'src/Badge.sol'), 'pragma solidity ^0.8.24;\ncontract PilotBadge { function ( }')
	const failure = await build('out/broken.cjs', esbuildPluginTevmc({ cwd: directory, quiet: true })).catch((e) => e)
	assert.match(failure.errors?.[0].text ?? '', /ParserError/)
	assert.ok(!existsSync(join(directory, 'out/broken.cjs')))
})

test('Rollup hooks: load, watch files, sidecar precedence', async () => {
	const directory = copyProject('rollup')
	const { rollupPluginTevmc } = await import('../plugin/index.mjs')
	const plugin = rollupPluginTevmc({ cwd: directory, executable: tevmcPath, solc: solcPath, quiet: true })
	const watched = []
	const context = { addWatchFile: (file) => watched.push(file) }
	const token = join(directory, 'src/Token.s.sol')
	const [code, again] = await Promise.all([plugin.load.call(context, token), plugin.load.call(context, token)])
	assert.equal(code, again)
	assert.match(code, /export const HarborCredit = createContract/)
	assert.deepEqual([...new Set(watched)].sort(), [join(directory, 'lib/units/Fixed.sol'), token])
	assert.equal(await plugin.load.call(context, join(directory, 'app/main.mjs')), null)
	const importer = join(directory, 'app/main.mjs')
	assert.equal(plugin.resolveId('../src/Token.s.sol', importer), null)
	writeFileSync(`${token}.ts`, 'export const HarborCredit = {}')
	assert.equal(plugin.resolveId('../src/Token.s.sol', importer), `${token}.ts`)
})

test('packing refuses a file that needs a dynamic loader', () => {
	assert.throws(() => assertStatic(process.execPath), /asks for a dynamic loader/)
	assert.throws(() => assertStatic(new URL(import.meta.url).pathname), /not a 64-bit ELF/)
})
