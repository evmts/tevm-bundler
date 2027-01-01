import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { toLocation } from '../src/diagnostics.mjs'
import { liveSolidity } from '../src/index.mjs'
import { createProject, entrySource, esbuild, esbuildOptions, loadMaintained, sol, write } from './helpers.mjs'

const bundle = async (root, plugin, extra = {}) =>
	esbuild.build({ ...esbuildOptions(root), plugins: [plugin], ...extra }).catch((error) => {
		if (!error.errors) throw error
		return error
	})

const maintainedBundle = async (root) => {
	const plugin = await loadMaintained()
	const { cwd } = process
	const { warn, error } = console
	// The maintained plugin only reads its project from process.cwd().
	process.cwd = () => root
	console.warn = () => {}
	console.error = () => {}
	try {
		return await bundle(root, plugin())
	} finally {
		process.cwd = cwd
		console.warn = warn
		console.error = error
	}
}

const token = `import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
contract Token is ERC20 { constructor() ERC20("T","T") {} }`

test('output is byte-identical to the maintained plugin, batched, separate and warm', async () => {
	const files = {
		'c/Owned.sol': sol('contract Owned { address public owner; event Changed(address indexed a); }'),
		'c/Token.sol': sol(token),
		'c/Votes.s.sol':
			sol(`import {ERC20Votes, ERC20} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Votes.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
contract Votes is ERC20Votes { constructor() ERC20("V","V") EIP712("V","1") {} }`),
		'c/Nft.s.sol': sol(`import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
contract Nft is ERC721 { constructor() ERC721("N","N") {} }`),
		'c/Multi.s.sol': sol(`import "./Token.sol"; import "./Owned.sol";
library L { function f(uint a) external pure returns (uint) { return a + 1; } }
/// @notice Deploys things
contract Multi is Owned { /// @notice Run it
function run() external returns (Token) { owner = msg.sender; L.f(2); return new Token(); } }`),
		'c/Mapped.sol': sol('import "@vendor/Lib.sol"; contract Mapped is Lib {}'),
		'vendor/Lib.sol': sol('contract Lib { function lib() external {} }'),
		'remappings.txt': '@vendor/=vendor/\n',
	}
	const paths = [
		...Object.keys(files)
			.filter((name) => name.startsWith('c/'))
			.map((name) => `../${name}`),
		'@openzeppelin/contracts/governance/TimelockController.sol',
		'@openzeppelin/contracts/token/ERC1155/ERC1155.sol',
	]
	const root = createProject({ ...files, 'src/app.js': entrySource(paths) })
	const expected = (await maintainedBundle(root)).outputFiles[0].text
	assert.match(expected, /deployedBytecode/)
	for (const plugin of [
		liveSolidity(),
		liveSolidity(),
		liveSolidity({ cacheDir: false, workers: 3 }),
		liveSolidity({ cacheDir: false, batch: false }),
	]) {
		assert.equal((await bundle(root, plugin)).outputFiles[0].text, expected)
	}
})

test('errors point into the Solidity source and are reported once', async () => {
	const root = createProject({
		'c/Dep.sol': sol('contract Dep { string s = unicode"é"; uint256 public ok = "oops"; }'),
		'c/A.sol': sol('import "./Dep.sol"; contract A is Dep {}'),
		'c/B.sol': sol('import "./Dep.sol"; contract B is Dep {}'),
		'src/app.js': "import {A} from '../c/A.sol'\nimport {B} from '../c/B.sol'\nconsole.log(A, B)\n",
	})
	const { errors } = await bundle(root, liveSolidity())
	assert.equal(errors.length, 1)
	const { file, line, column, length, lineText } = errors[0].location
	assert.deepEqual([file, line], ['c/Dep.sol', 3])
	assert.equal(
		Buffer.from(lineText)
			.subarray(column, column + length)
			.toString(),
		'"oops"',
	)

	// Negative control: the maintained plugin reports a location inside esbuild itself.
	const maintained = await maintainedBundle(root)
	assert.ok(maintained.errors.length >= 1)
	assert.ok(maintained.errors.every(({ location }) => !location?.file.endsWith('.sol')))
})

test('an error on a line whose import path was rewritten keeps its column', async () => {
	const line = 'import {Missing} from "./Dep.sol"; contract A { uint x = "bad"; }'
	const compiled = line.replace('./Dep.sol', '/a/much/longer/path/Dep.sol')
	const at = (text) => {
		const start = compiled.indexOf(text)
		const location = toLocation('A.sol', `// é\n${line}`, `// é\n${compiled}`, start + 6, start + 6 + text.length)
		assert.equal(location.line, 2)
		return line.slice(location.column, location.column + location.length)
	}
	assert.equal(at('"bad"'), '"bad"')
	assert.equal(at('Missing'), 'Missing')

	const root = createProject({
		'c/Dep.sol': sol('contract Dep {}'),
		'c/A.sol': sol(line),
		'src/app.js': entrySource(['../c/A.sol']),
	})
	const { errors } = await bundle(root, liveSolidity())
	assert.equal(errors[0].location.line, 3)
	assert.match(errors[0].text, /Missing/)
})

test('independent broken files are all reported in one build', async () => {
	const root = createProject({
		'c/A.sol': sol('contract A { uint x = "a"; }'),
		'c/B.sol': sol('contract B { function ( }'),
		'c/C.sol': sol('import "./Nowhere.sol"; contract C {}'),
		'c/D.sol': sol('contract D {}'),
		'src/app.js': entrySource(['../c/A.sol', '../c/B.sol', '../c/C.sol', '../c/D.sol']),
	})
	const { errors } = await bundle(root, liveSolidity())
	assert.deepEqual([...new Set(errors.map(({ location }) => location.file))].sort(), ['c/A.sol', 'c/B.sol', 'c/C.sol'])
})

const watchRecovery = async (plugin, root, broken, fix) => {
	const builds = []
	const context = await esbuild.context({
		...esbuildOptions(root),
		plugins: [plugin, { name: 'log', setup: (build) => build.onEnd(({ errors }) => void builds.push(errors.length)) }],
	})
	const until = async (condition, ms) => {
		for (const end = Date.now() + ms; Date.now() < end; ) {
			if (condition()) return true
			await sleep(20)
		}
		return false
	}
	try {
		await context.watch()
		await until(() => builds.length === 1, 20_000)
		if (broken) {
			write(root, broken)
			await until(() => builds.at(-1) > 0, 10_000)
		}
		assert.ok(builds.at(-1) > 0, 'the build must be broken before the fix')
		write(root, fix)
		return await until(() => builds.at(-1) === 0, 8_000)
	} finally {
		await context.dispose()
	}
}

const watched = () =>
	createProject({
		'c/Dep.sol': sol('contract Dep { uint256 public ok; }'),
		'c/A.sol': sol('import "./Dep.sol"; contract A is Dep {}'),
		'src/app.js': entrySource(['../c/A.sol']),
	})
const brokenDependency = { 'c/Dep.sol': sol('contract Dep { uint256 public ok = "x"; }') }
const fixedDependency = { 'c/Dep.sol': sol('contract Dep { uint256 public ok = 1; }') }

test('watch mode recovers when a broken dependency is fixed', async () => {
	assert.equal(await watchRecovery(liveSolidity(), watched(), brokenDependency, fixedDependency), true)
})

test('negative control: the maintained plugin stays broken after the fix', async () => {
	const root = watched()
	const plugin = await loadMaintained()
	const { cwd } = process
	const { warn, error } = console
	process.cwd = () => root
	console.warn = () => {}
	console.error = () => {}
	try {
		assert.equal(await watchRecovery(plugin(), root, brokenDependency, fixedDependency), false)
	} finally {
		process.cwd = cwd
		console.warn = warn
		console.error = error
	}
})

test('watch mode recovers when a missing import is created', async () => {
	const root = createProject({
		'c/A.sol': sol('import "./Later.sol"; contract A is Later {}'),
		'src/app.js': entrySource(['../c/A.sol']),
	})
	const fix = { 'c/Later.sol': sol('contract Later {}') }
	assert.equal(await watchRecovery(liveSolidity(), root, undefined, fix), true)
})

test('invalid worker counts fail before allocating a worker', () => {
	for (const workers of [0, -1, Number.NaN, 1.5, Number.POSITIVE_INFINITY, 9]) {
		assert.throws(() => liveSolidity({ workers }).setup({}), /workers must be an integer/)
	}
})

test('the cache rejects malformed metadata and ignores embedded module code', async () => {
	const root = createProject({
		'c/A.sol': sol('contract A { function ok() external {} }'),
		'src/app.js': entrySource(['../c/A.sol']),
	})
	const text = async () => (await bundle(root, liveSolidity())).outputFiles[0].text
	const first = await text()
	const manifest = join(root, '.tevm/live/manifest.json')
	const snapshot = JSON.parse(readFileSync(manifest, 'utf8'))
	const [entry] = Object.values(snapshot.entries)
	entry.code = 'throw Error("invalid module")'
	writeFileSync(manifest, JSON.stringify(snapshot))
	assert.equal(await text(), first)
	entry.files = [null]
	writeFileSync(manifest, JSON.stringify(snapshot))
	assert.equal(await text(), first)
	writeFileSync(manifest, JSON.stringify({ version: snapshot.version, entries: null }))
	assert.equal(await text(), first)
})

test('the cache never serves stale, tampered or differently configured output', async () => {
	const root = createProject({
		'v1/Lib.sol': sol('contract Lib { function one() external {} }'),
		'v2/Lib.sol': sol('contract Lib { function two() external {} }'),
		'c/A.sol': sol('import "@v/Lib.sol"; contract A is Lib {}'),
		'remappings.txt': '@v/=v1/\n',
		'src/app.js': entrySource(['../c/A.sol']),
	})
	const text = async () => (await bundle(root, liveSolidity())).outputFiles[0].text
	const first = await text()
	assert.match(first, /one\(\)/)

	const cache = join(root, '.tevm/live')
	const [blob] = readdirSync(cache).filter((name) => name.endsWith('.mjs'))
	writeFileSync(join(cache, blob), 'export const A = "tampered"')
	assert.equal(await text(), first)

	writeFileSync(join(cache, 'manifest.json'), '{"version":')
	assert.equal(await text(), first)

	write(root, { 'v1/Lib.sol': sol('contract Lib { function uno() external {} }') })
	assert.match(await text(), /uno\(\)/)

	write(root, { 'remappings.txt': '@v/=v2/\n' })
	assert.match(await text(), /two\(\)/)
})

test('warnings survive a warm cache and third-party warnings stay quiet', async () => {
	const root = createProject({
		'c/A.sol': sol('contract A { function f() external { uint256 unused; } }'),
		'src/app.js': entrySource(['../c/A.sol', '@openzeppelin/contracts/utils/cryptography/ECDSA.sol']),
	})
	for (const _ of ['cold', 'warm']) {
		const { warnings } = await bundle(root, liveSolidity())
		assert.ok(warnings.length > 0)
		assert.ok(warnings.every(({ location }) => location.file === 'c/A.sol'))
	}
})

test('a warm one-shot build exits without starting the compiler, and the bundle runs', async () => {
	const root = createProject({
		'c/A.s.sol': sol(`${token.replace('contract Token', 'contract A')}`),
		'src/app.js': "import {A} from '../c/A.s.sol'\nconsole.log(A.name, A.abi.length > 5, A.bytecode.length > 1000)\n",
	})
	const script = `import { Worker } from 'node:worker_threads'
import { syncBuiltinESMExports } from 'node:module'
import * as threads from 'node:worker_threads'
let started = 0
threads.default.Worker = class extends Worker { constructor(...args) { super(...args); started++ } }
syncBuiltinESMExports()
const { liveSolidity } = await import(${JSON.stringify(new URL('../src/index.mjs', import.meta.url).href)})
const { esbuild, esbuildOptions } = await import(${JSON.stringify(new URL('./helpers.mjs', import.meta.url).href)})
await esbuild.build({ ...esbuildOptions(${JSON.stringify(root)}), external: [], format: 'cjs', write: true, outfile: 'out.cjs', plugins: [liveSolidity()] })
console.log(started)`
	write(root, { 'build.mjs': script })
	const run = (file) => promisify(execFile)(process.execPath, [file], { cwd: root, timeout: 60_000 })
	assert.equal((await run('build.mjs')).stdout.trim(), '1')
	assert.equal((await run('build.mjs')).stdout.trim(), '0')
	assert.ok(existsSync(join(root, 'out.cjs')) && readFileSync(join(root, 'out.cjs'), 'utf8').includes('0x'))
	assert.equal((await run('out.cjs')).stdout.trim(), 'A true true')
})
