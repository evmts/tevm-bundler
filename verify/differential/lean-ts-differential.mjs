#!/usr/bin/env node
/**
 * Lean <-> TypeScript differential fuzzer.
 *
 * Generates seeded random inputs, runs the production functions on them, and compares every
 * answer with the Lean 4 oracle built from `verify/lean` (`lake build`). One mismatch fails.
 *
 * | Target | Production function                                   | Lean model                 |
 * | ------ | ----------------------------------------------------- | -------------------------- |
 * | cache  | `getArtifactsPath`, `getMetadataPath`                 | `CacheConfinement.entryDir` |
 * | remap  | `resolveImportPath` (remapping and local branches)    | `Remapping.select`, `isWithin` |
 * | scan   | `scanSolidityImports`                                 | `Scanner.scan`             |
 * | sol    | `isSolidity`                                          | `VirtualModule.isSolidity` |
 * | hash   | `hashText`                                            | `Lsp.hashText`             |
 * | graph  | `moduleFactory` (sync and async)                      | `Graph.resolve`            |
 *
 * Oracle protocol: one request per line, tab-separated fields. Text fields are four lowercase
 * hex digits per UTF-16 code unit.
 *
 *   DIFF_SEED=7 DIFF_RUNS=50000 node verify/differential/lean-ts-differential.mjs
 *
 * The model is POSIX only. The script refuses to run on Windows.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cacheHash } from '../../packages/bundler-cache/src/cacheHash.js'
import { getArtifactsPath } from '../../packages/bundler-cache/src/getArtifactsPath.js'
import { getMetadataPath } from '../../packages/bundler-cache/src/getMetadataPath.js'
import { hashText } from '../../packages/lsp/src/hashText.ts'
import { moduleFactory } from '../../packages/resolutions/src/moduleFactory.js'
import { isSolidity } from '../../packages/resolutions/src/utils/isSolidity.js'
import { resolveImportPath } from '../../packages/resolutions/src/utils/resolveImportPath.js'
import { scanSolidityImports } from '../../packages/resolutions/src/utils/scanSolidityImports.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const oracle = path.join(here, '..', 'lean', '.lake', 'build', 'bin', 'tevm-bundler-oracle')
const SEED = Number(process.env['DIFF_SEED'] ?? 0x7e5b0d1e) >>> 0
const RUNS = Math.max(1, Number(process.env['DIFF_RUNS'] ?? 2000))

if (path.sep !== '/') {
	console.error('FAIL: the Lean model covers POSIX paths only')
	process.exit(1)
}
if (!existsSync(oracle)) {
	console.error(`FAIL: Lean oracle not found at ${oracle}. Run \`lake build\` in verify/lean first.`)
	process.exit(1)
}

/**
 * Loads the same `effect/Effect` module instance that `@tevm/resolutions` imports.
 */
const loadEffect = async () => {
	const requireFromResolutions = createRequire(path.join(here, '..', '..', 'packages', 'resolutions', 'package.json'))
	const packageJsonPath = requireFromResolutions.resolve('effect/package.json')
	let entry = JSON.parse(readFileSync(packageJsonPath, 'utf8')).exports['./Effect']
	while (typeof entry !== 'string') entry = entry.import ?? entry.default
	return import(pathToFileURL(path.join(path.dirname(packageJsonPath), entry)).href)
}
const { either, runPromise, runSync } = await loadEffect()

const makeRng = (seed) => {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const int = (min, max) => min + Math.floor(next() * (max - min + 1))
	return {
		int,
		bool: (p = 0.5) => next() < p,
		pick: (items) => items[int(0, items.length - 1)],
		list: (min, max, make) => Array.from({ length: int(min, max) }, make),
	}
}

const hex = (text) => Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(4, '0')).join('')
const unhex = (encoded) =>
	(encoded.match(/.{4}/g) ?? []).map((unit) => String.fromCharCode(Number.parseInt(unit, 16))).join('')

/** @type {Array<{ target: string, request: string, expected: string, describe: () => string }>} */
const cases = []
const add = (target, fields, expected, describe) =>
	cases.push({ target, request: [target, ...fields].join('\t'), expected, describe })

// ---------------------------------------------------------------- cache

const CACHE_SEGMENTS = [
	'..',
	'...',
	'.',
	'',
	'src',
	'contracts',
	'lib',
	'etc',
	'__external__',
	'___external__',
	'____external__',
	'__external__x',
	'_',
	'__projects__',
	'with space',
	'a\\b',
	'..\\..',
	'$&',
	'ünï',
	'日本',
	'C:',
	'virtual:tevm',
]
const CACHE_ITEMS = { dts: 'contract.d.ts', artifactsJson: 'artifacts.json', mjs: 'contract.mjs' }

const generateCache = (rng) => {
	const cwd = rng.pick(['/workspace/project', '/workspace/project/nested/app', '/tmp/tevm app', '/', '/w/__external__'])
	const cacheDir = rng.pick([
		'.tevm',
		'.cache/tevm',
		'./.tevm/',
		'../shared/.tevm',
		'/tmp/shared-cache',
		'/tmp/a/../cache/',
	])
	const prefix = rng.pick(['', '', '/', './', '../', '../../../', `${cwd}/`, `${cwd}/`, 'C:\\'])
	const entry = `${prefix}${rng.list(1, 6, () => rng.pick(CACHE_SEGMENTS)).join('/')}/Contract${rng.int(0, 9)}.sol`
	const item = rng.pick(Object.keys(CACHE_ITEMS))
	const artifacts = getArtifactsPath(entry, item, cwd, cacheDir)
	const metadata = getMetadataPath(entry, cwd, cacheDir)
	if (metadata.dir !== artifacts.dir || metadata.path !== path.join(artifacts.dir, 'metadata.json')) {
		throw new Error(`getMetadataPath disagrees with getArtifactsPath for ${JSON.stringify({ entry, cwd, cacheDir })}`)
	}
	add(
		'cache',
		[hex(cwd), hex(cacheDir), hex(cacheHash(path.resolve(cwd)).slice(0, 16)), hex(entry), hex(CACHE_ITEMS[item])],
		`${hex(artifacts.dir)}\t${hex(artifacts.path)}`,
		() => JSON.stringify({ entry, item, cwd, cacheDir, production: artifacts }),
	)
	return { key: `${cwd}\0${cacheDir}`, resolvedEntry: path.resolve(cwd, entry), dir: artifacts.dir }
}

// ---------------------------------------------------------------- remap

const REMAP_KEYS = ['lib/', 'lib/sub/', '@oz/', '@oz', '@oz/contracts/', 'ds-test/', 'bare', 'b']
const REMAP_VALUES = [
	'/proj/lib/',
	'/proj/lib',
	'/proj/node_modules/@oz/contracts/',
	'/proj/lib\\forge-std\\src\\',
	'/proj/lib/../vendor/',
	'/proj/lib-evil',
	'lib/forge-std/src/',
	'vendor',
	'/',
]
const REMAP_REST = ['..', '.', '', 'a', 'src', 'Token.sol', '..\\..', '..\\etc', 'a\\..\\..', '$&', '-evil', 'x y']

const generateRemap = (rng) => {
	const cwd = process.cwd()
	const importer = rng.pick(['/proj/src/Main.sol', '/proj/src/nested/deep/Main.sol', '/Main.sol'])
	/** @type {Record<string, string>} */
	const remappings = {}
	for (const key of rng.list(0, 4, () => rng.pick(REMAP_KEYS))) remappings[key] = rng.pick(REMAP_VALUES)
	const rest = rng.list(0, 5, () => rng.pick(REMAP_REST)).join(rng.pick(['/', '/', '\\']))
	const kind = rng.int(0, 9)
	const importPath =
		kind < 6
			? `${rng.pick(REMAP_KEYS)}${rest}`
			: kind < 9
				? `${rng.pick(['./', '../', '.', '..\\'])}${rest}`
				: `zz-no-such-module-${rng.int(0, 99)}/${rest}`
	const result = runSync(either(resolveImportPath(importer, importPath, remappings, [], true)))
	const expected =
		result._tag === 'Right'
			? `${Object.keys(remappings).some((key) => importPath.startsWith(key)) ? 'OK' : 'LOCAL'}\t${hex(result.right)}`
			: String(result.left.cause?.message).includes('escapes remapping target')
				? 'ESCAPE'
				: 'NODE'
	add(
		'remap',
		[
			hex(cwd),
			hex(importer),
			hex(importPath),
			...Object.entries(remappings).flatMap(([key, value]) => [hex(key), hex(value)]),
		],
		expected,
		() => JSON.stringify({ importer, importPath, remappings, production: result }),
	)
}

// ---------------------------------------------------------------- scan

const SCAN_TOKENS = [
	'import',
	'import ',
	' ',
	' ',
	'\n',
	'\r',
	'\r\n',
	'"',
	"'",
	'\\',
	'\\"',
	'//',
	'/*',
	'*/',
	'/',
	'*',
	';',
	'{A}',
	' from ',
	' as B',
	'./A.sol',
	'../lib/B.sol',
	'reimport',
	'importer',
	'_',
	'$',
	'x',
	'contract C {}',
	'string s = ',
	'é',
]

const generateScan = (rng) => {
	const code = rng.list(0, 24, () => rng.pick(SCAN_TOKENS)).join('')
	const imports = scanSolidityImports(code)
	add('scan', [hex(code)], imports.map(({ start, end }) => `${start},${end}`).join(';'), () =>
		JSON.stringify({ code, production: imports }),
	)
}

// ---------------------------------------------------------------- sol

const SOL_PIECES = ['.sol', '/.sol', '.s.sol', 'A', 'dir/', '.', '/', 'sol', '.SOL', '.sol.d.ts', '.sol.ts', ' ', '']

const generateSol = (rng) => {
	const name = rng.list(0, 4, () => rng.pick(SOL_PIECES)).join('')
	add('sol', [hex(name)], isSolidity(name) ? '1' : '0', () => JSON.stringify({ name, production: isSolidity(name) }))
}

// ---------------------------------------------------------------- hash

const generateHash = (rng) => {
	// Any UTF-16 code unit except surrogates, which a Lean `Char` cannot hold.
	const unit = () => rng.pick([rng.int(0x20, 0x7e), rng.int(0, 0xd7ff), rng.int(0xe000, 0xffff), 0xffff])
	const text = String.fromCharCode(...rng.list(0, 64, unit))
	add('hash', [hex(text)], String(hashText(text)), () => JSON.stringify({ text, production: hashText(text) }))
}

// ---------------------------------------------------------------- graph

const generateGraph = async (rng) => {
	const size = rng.int(1, 7)
	const adjacency = Array.from({ length: size }, () => rng.list(0, 3, () => rng.int(0, size - 1)))
	const root = rng.int(0, size - 1)
	const file = (index) => `/graph/N${index}.sol`
	const sources = new Map(
		adjacency.map((imports, index) => [
			file(index),
			`pragma solidity ^0.8.20;\n${imports.map((dep) => `import "./N${dep}.sol";\n`).join('')}contract N${index} {}\n`,
		]),
	)
	const read = (filePath) => {
		const source = sources.get(filePath)
		if (source === undefined) throw new Error(`ENOENT ${filePath}`)
		return source
	}
	const fao = {
		readFileSync: read,
		readFile: async (filePath) => read(filePath),
		existsSync: (filePath) => sources.has(filePath),
		exists: async (filePath) => sources.has(filePath),
	}
	const run = (sync) => moduleFactory(file(root), read(file(root)), {}, [], fao, sync)
	const syncModules = runSync(run(true))
	const asyncModules = await runPromise(run(false))
	const order = (modules) => Array.from(modules.keys(), (id) => Number(id.slice('/graph/N'.length, -'.sol'.length)))
	const expected = order(syncModules).join(',')
	if (order(asyncModules).join(',') !== expected) {
		throw new Error(`moduleFactory sync/async order differs for ${JSON.stringify({ adjacency, root })}`)
	}
	for (const [id, module] of syncModules) {
		const index = Number(id.slice('/graph/N'.length, -'.sol'.length))
		const asyncModule = asyncModules.get(id)
		if (
			module.importedIds.join() !== adjacency[index].map(file).join() ||
			asyncModule?.code !== module.code ||
			asyncModule?.importedIds.join() !== module.importedIds.join()
		) {
			throw new Error(`moduleFactory module ${id} differs for ${JSON.stringify({ adjacency, root })}`)
		}
	}
	add('graph', [String(root), ...adjacency.map((imports) => imports.join(','))], expected, () =>
		JSON.stringify({ adjacency, root, production: expected }),
	)
}

// ---------------------------------------------------------------- run

const rng = makeRng(SEED)
/** @type {Map<string, Map<string, string>>} */
const cacheDirOwners = new Map()
let injectivityChecks = 0
for (let run = 0; run < RUNS; run++) {
	const { key, resolvedEntry, dir } = generateCache(rng)
	const owners = cacheDirOwners.get(key) ?? new Map()
	cacheDirOwners.set(key, owners)
	const owner = owners.get(dir)
	if (owner !== undefined && owner !== resolvedEntry) {
		console.error(`FAIL: cache directory ${dir} is shared by ${owner} and ${resolvedEntry}`)
		process.exit(1)
	}
	owners.set(dir, resolvedEntry)
	injectivityChecks++
	generateRemap(rng)
	generateScan(rng)
	generateSol(rng)
	generateHash(rng)
	await generateGraph(rng)
}

const result = spawnSync(oracle, [], {
	input: `${cases.map(({ request }) => request).join('\n')}\n`,
	encoding: 'utf8',
	maxBuffer: 1 << 30,
})
if (result.status !== 0) {
	console.error(`FAIL: Lean oracle exited with ${result.status ?? result.signal}: ${result.stderr}`)
	process.exit(1)
}
const answers = result.stdout.split('\n')
if (answers.pop() !== '' || answers.length !== cases.length) {
	console.error(`FAIL: Lean oracle answered ${answers.length} of ${cases.length} requests`)
	process.exit(1)
}

/** @type {Record<string, number>} */
const perTarget = {}
let mismatches = 0
cases.forEach(({ target, expected, describe }, index) => {
	perTarget[target] = (perTarget[target] ?? 0) + 1
	if (answers[index] === expected) return
	mismatches++
	if (mismatches <= 10) {
		const decode = (line) => line.split('\t').map((field) => (/^([0-9a-f]{4})+$/.test(field) ? unhex(field) : field))
		console.error(`MISMATCH ${target} #${index}: ${describe()}`)
		console.error(`  production: ${JSON.stringify(decode(expected))}`)
		console.error(`  lean:       ${JSON.stringify(decode(answers[index]))}`)
	}
})

const counts = Object.entries(perTarget)
	.map(([target, count]) => `${target}=${count}`)
	.join(' ')
console.log(
	`differential: seed=${SEED} ${counts} vectors=${cases.length} cache_injectivity_checks=${injectivityChecks} mismatches=${mismatches}`,
)
process.exit(mismatches === 0 ? 0 : 1)
