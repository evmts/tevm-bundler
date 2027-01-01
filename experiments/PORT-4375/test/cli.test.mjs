import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, globSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyProject, load, newDirectory, packages, solcPath, tevmc } from './helpers.mjs'

const pragma = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.24;\n'
const write = (directory, files) => {
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(directory, name, '..'), { recursive: true })
		writeFileSync(join(directory, name), text)
	}
	return directory
}
const small = (name, files) => write(newDirectory(name), files)
const outputs = (directory, extension = 'ts') =>
	Object.fromEntries(
		globSync(`src/**/*.sol.${extension}`, { cwd: directory })
			.sort()
			.map((file) => [file, createHash('sha256').update(readFileSync(join(directory, file))).digest('hex')]),
	)
const gen = (directory, ...args) => tevmc(['gen', directory, '--quiet', '--stats', ...args])

test('a fresh checkout reuses a restored cache, and an edit does not', () => {
	const first = copyProject('checkout')
	assert.deepEqual([gen(first).stats.cacheHits, gen(first).stats.cacheHits], [0, 5])

	// A CI job checks out the same path again: equal contents, new times, only `.tevm` restored.
	const later = new Date(Date.now() + 60_000)
	for (const file of globSync('{src,lib}/**/*.sol', { cwd: first })) utimesSync(join(first, file), later, later)
	const { stats } = gen(first)
	assert.deepEqual([stats.cacheHits, stats.solcRuns], [5, 0])

	// Token.s.sol and Ledger.s.sol import this library. Nothing else may recompile, and nothing less.
	const library = join(first, 'lib/units/Fixed.sol')
	const before = outputs(first)
	writeFileSync(library, readFileSync(library, 'utf8').replace('10 **', '100 **'))
	assert.equal(gen(first).stats.cacheHits, 3)
	const after = outputs(first)
	const changed = Object.keys(after).filter((file) => after[file] !== before[file])
	assert.deepEqual(changed, ['src/Ledger.s.sol.ts', 'src/Token.s.sol.ts'])
})

test('--relocatable: same bytes and shared cache from any directory, the default differs', () => {
	const [here, there] = [copyProject('here'), copyProject('a-longer-name-over-there')]
	gen(here)
	gen(there)
	assert.notDeepEqual(outputs(here), outputs(there), 'absolute names are expected to leak into bytecode')

	gen(here, '--relocatable')
	cpSync(join(here, '.tevm'), join(there, '.tevm'), { recursive: true })
	assert.equal(gen(there, '--relocatable').stats.cacheHits, 5)
	assert.deepEqual(outputs(here), outputs(there))
	gen(there, '--relocatable', '--no-cache')
	assert.deepEqual(outputs(here), outputs(there), 'a clean compile must agree with the shared cache')
})

test('one broken contract fails alone and says where', () => {
	const directory = small('broken', {
		'src/Good.sol': `${pragma}contract Good { function a() external {} }`,
		'src/Bad.sol': `${pragma}contract Bad { function ( }`,
		'src/Lost.sol': `${pragma}import "./Nowhere.sol";\ncontract Lost {}`,
	})
	const { status, stderr } = gen(directory)
	assert.equal(status, 1)
	assert.match(stderr, /Bad\.sol: ParserError[\s\S]*Bad\.sol:3:27/)
	assert.match(stderr, /Lost\.sol: cannot read .*Nowhere\.sol/)
	assert.deepEqual(Object.keys(outputs(directory)), ['src/Good.sol.ts'])
})

test('a remapped import cannot leave its target', () => {
	const directory = small('escape', {
		'remappings.txt': '@lib/=vendor/lib/\n',
		'vendor/secret.sol': `${pragma}contract Secret {}`,
		'vendor/lib/ok.sol': `${pragma}contract Ok {}`,
		'src/In.sol': `${pragma}import "@lib/sub/../ok.sol";\ncontract In {}`,
		'src/Out.sol': `${pragma}import "@lib/../secret.sol";\ncontract Out {}`,
	})
	const { status, stderr } = gen(directory)
	assert.equal(status, 1)
	assert.match(stderr, /Out\.sol: cannot resolve import "@lib\/\.\.\/secret\.sol".*leaves the remapping target/)
	assert.deepEqual(Object.keys(outputs(directory)), ['src/In.sol.ts'])
})

test('the longest remapping wins, then node_modules and libs are searched', () => {
	const directory = small('resolve', {
		'tevm.config.json': '{ "remappings": { "@a/": "one/" }, "libs": ["libs"], /* c */ }',
		'remappings.txt': '@a/b/=two/\r\n',
		'one/b/X.sol': 'not solidity',
		'two/X.sol': `${pragma}contract FromTwo {}`,
		'one/Y.sol': `${pragma}contract FromOne {}`,
		'node_modules/pkg/Z.sol': `${pragma}contract FromModules {}`,
		'libs/dep/W.sol': `${pragma}contract FromLibs {}`,
		'src/deep/All.sol': `${pragma}import "@a/b/X.sol"; import "@a/Y.sol"; import "pkg/Z.sol"; import "dep/W.sol";
			contract All is FromTwo, FromOne, FromModules, FromLibs {}`,
	})
	assert.equal(gen(directory).status, 0)
})

test('a damaged cache entry is recompiled, an unwritable cache is only a warning', () => {
	const directory = small('damage', { 'src/A.sol': `${pragma}contract A { uint public x; }` })
	gen(directory)
	const good = outputs(directory)
	const [entry] = globSync('.tevm/__tevmc__/*/*.json', { cwd: directory }).map((file) => join(directory, file))
	for (const damage of [(s) => s.replace('uint256', 'uint255'), (s) => s.slice(0, -5), () => '']) {
		writeFileSync(entry, damage(readFileSync(entry, 'utf8')))
		assert.equal(gen(directory).stats.cacheHits, 0)
		assert.deepEqual(outputs(directory), good)
		assert.equal(gen(directory).stats.cacheHits, 1)
	}
	writeFileSync(join(directory, 'blocked'), '')
	const { status, stderr } = gen(directory, '--cache', 'blocked/cache')
	assert.equal(status, 0)
	assert.match(stderr, /cannot cache in/)
})

test('--check reports drift without writing, and gen leaves current files alone', () => {
	const directory = small('check', { 'src/A.sol': `${pragma}contract A {}` })
	assert.equal(gen(directory, '--check').status, 1)
	assert.ok(!existsSync(join(directory, 'src/A.sol.ts')))
	gen(directory)
	assert.equal(gen(directory, '--check').status, 0)
	const written = statSync(join(directory, 'src/A.sol.ts')).mtimeMs
	gen(directory)
	assert.equal(statSync(join(directory, 'src/A.sol.ts')).mtimeMs, written)
	writeFileSync(join(directory, 'src/A.sol'), `${pragma}contract A { uint public x; }`)
	const { status, stderr } = gen(directory, '--check')
	assert.equal(status, 1)
	assert.match(stderr, /out of date: .*A\.sol\.ts/)
})

test('a file without contracts, and a pragma without a patch number, still produce modules', () => {
	const directory = small('loose', {
		'src/Types.sol': `${pragma}struct Point { uint x; }`,
		'src/Loose.sol': '// SPDX-License-Identifier: MIT\npragma solidity ^0.8;\nimport {Point} from "./Types.sol";\ncontract Loose { Point public p; }',
	})
	assert.equal(gen(directory).status, 0)
	assert.match(readFileSync(join(directory, 'src/Types.sol.ts'), 'utf8'), /^\/\/ .*\nexport \{\}\n$/)
})

test('a wrong solc version, a missing solc and foundryProject are refused with a reason', () => {
	const directory = small('refuse', { 'src/A.sol': `${pragma}contract A {}` })
	assert.equal(gen(directory, '--solc-version', '0.8.39').status, 0)
	assert.match(gen(directory, '--solc-version', '0.8.30').stderr, /solc is 0\.8\.39.*asks for 0\.8\.30/)
	assert.match(gen(directory, '--solc', '/nope').stderr, /cannot run solc at \/nope/)
	writeFileSync(join(directory, 'tevm.config.json'), '{ "foundryProject": true }')
	assert.match(gen(directory).stderr, /foundryProject/)
})

test('the solc npm package can stand in where the native solc cannot start, with the same output', () => {
	const directory = copyProject('wasm')
	const native = join(directory, 'needs-a-loader')
	writeFileSync(native, '#!/no/such/loader\n', { mode: 0o755 })
	assert.match(gen(directory, '--solc', native).stderr, /The file exists.*need glibc.*solc-wasm/)

	const wrapper = fileURLToPath(new URL('../npm/solc-wasm.mjs', import.meta.url))
	const script = join(directory, 'solc-wasm')
	writeFileSync(script, `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`, { mode: 0o755 })
	const { status, stderr } = tevmc(['gen', directory, '--quiet', '--no-cache', '--solc', script], {
		cwd: join(packages, 'base-bundler'),
	})
	assert.equal(status, 0, stderr)
	const fromWasm = outputs(directory)
	assert.equal(Object.keys(fromWasm).length, 5)
	gen(directory, '--no-cache')
	assert.deepEqual(outputs(directory), fromWasm)
})

test('it needs nothing from its environment but solc', () => {
	const directory = small('bare', { 'src/A.sol': `${pragma}contract A {}` })
	const { status } = tevmc(['gen', '.', '--solc', solcPath], { env: { PATH: '', HOME: '', TEVMC_SOLC: '' }, cwd: directory })
	assert.equal(status, 0)
})

test('processes sharing one cache do not corrupt it', async () => {
	const { spawn } = await import('node:child_process')
	const directory = copyProject('race')
	const run = () =>
		new Promise((resolve) => {
			const args = ['gen', directory, '--quiet', '--format', 'mjs']
			spawn(process.env.TEVMC, args, { stdio: 'ignore', env: { TEVMC_SOLC: solcPath } }).on('close', resolve)
		})
	assert.deepEqual(await Promise.all([run(), run(), run()]), [0, 0, 0])
	const shared = outputs(directory, 'mjs')
	const { stats } = gen(directory, '--format', 'mjs')
	assert.equal(stats.cacheHits, 5)
	gen(directory, '--format', 'mjs', '--no-cache')
	assert.deepEqual(outputs(directory, 'mjs'), shared)
	assert.deepEqual(globSync('.tevm/**/*.tmp', { cwd: directory }), [])
})

test('load answers every id, including failures', () => {
	const directory = small('load', {
		'src/A.s.sol': `${pragma}contract A { uint public x; }`,
		'src/B.sol': `${pragma}contract B {`,
	})
	const reply = load({ cwd: directory, ids: ['src/A.s.sol', 'src/B.sol'] })
	assert.match(reply['src/A.s.sol'].code, /"bytecode": "0x/)
	assert.deepEqual(reply['src/A.s.sol'].watch, [join(directory, 'src/A.s.sol')])
	assert.match(reply['src/B.sol'].error, /ParserError/)
})
