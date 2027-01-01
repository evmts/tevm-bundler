/**
 * End-to-end tests against the real TypeScript 7 compiler and language server.
 *
 *   node --test test/typescript.test.mjs      (MODULES=<node_modules>)
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs, { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { createProject, LanguageServer, root, tsc7Path } from '../bench/lib.mjs'

const modules = resolve(process.env.MODULES ?? 'node_modules')
const vault = readFileSync(join(root, 'demo/contracts/Vault.sol'), 'utf8')
const index = readFileSync(join(root, 'demo/src/index.ts'), 'utf8')

const check = (project) => {
	const result = spawnSync(tsc7Path(modules), ['-p', project, '--runExternalCode'], { cwd: project, encoding: 'utf8' })
	return {
		status: result.status,
		codes: [...result.stdout.matchAll(/^(\S+?)\((\d+),.*?error (TS\d+)/gm)].map((m) => `${m[1]}:${m[2]} ${m[3]}`),
	}
}

const wrong = `import { Vault } from '../contracts/Vault.sol'
const vault = Vault.withAddress('0x2222222222222222222222222222222222222222')
export const a = vault.read.noSuchFunction()
export const b = vault.read.balanceOf(123)
export const c = vault.write.balanceOf('0x1111111111111111111111111111111111111111')
export const d = Vault.deploy()
export const e = vault.events.NoSuchEvent({})
export const f = vault.read.balanceOf()
`

for (const arm of ['solmap', 'solc']) {
	test(`${arm}: tsc accepts correct uses and rejects each wrong one`, () => {
		assert.deepEqual(check(createProject(modules, arm)), { status: 0, codes: [] })
		const { codes } = check(createProject(modules, arm, { 'src/wrong.ts': wrong }))
		assert.deepEqual(
			codes.map((code) => code.split(' ')[0]),
			[3, 4, 5, 6, 7, 8].map((line) => `src/wrong.ts:${line}`),
		)
	})
}

test('without a content mapper the import has no types (negative control)', () => {
	const { status, codes } = check(createProject(modules, 'none'))
	assert.equal(status, 2)
	assert.deepEqual(codes, ['src/index.ts:1 TS2307'])
})

test('generated modules are valid under strict checking of the declarations themselves', () => {
	const project = createProject(modules, 'solmap')
	const path = join(project, 'tsconfig.json')
	const config = JSON.parse(readFileSync(path, 'utf8'))
	config.contentMappers[0].options = { check: true }
	writeFileSync(path, JSON.stringify(config))
	assert.deepEqual(check(project), { status: 0, codes: [] })
})

/** Today's generator, unmodified, as an ordinary module next to the mapped contract. */
const todayModule = (project) => {
	const require = createRequire(join(modules, 'x.js'))
	const { bundler, createCache } = require(join(modules, '.solmap-baseline/pipeline.cjs'))
	const silent = { info() {}, log() {}, warn() {}, error() {} }
	const config = { remappings: {}, libs: [], jsonAsConst: [], foundryProject: false, cacheDir: '.tevm' }
	const plugin = bundler(config, silent, fs, require('solc'), createCache('.tevm', fs, project), '@tevm/contract')
	return plugin.resolveDtsSync(join(project, 'contracts/Vault.sol'), project, false, false).code
}

const parity = `import type { Vault as Next } from '../contracts/Vault.sol'
import type { Vault as Today } from './today.js'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Members<T> = Exclude<keyof T, symbol | number>
type Contracts = [ReturnType<typeof Next.withAddress<'0x1'>>, ReturnType<typeof Today.withAddress<'0x1'>>]
type Side<K extends 'read' | 'write' | 'events'> = [Contracts[0][K], Contracts[1][K]]
/** The members of one side whose accepted arguments or returned action differ. */
type Different<N, T> = {
	[K in Members<N> & Members<T>]: N[K] extends (...a: infer A) => infer R
		? T[K] extends (...a: infer B) => infer S
			? A extends B ? (R extends S ? never : K) : K
			: K
		: K
}[Members<N> & Members<T>]

export const names: [
	Equal<Members<Side<'read'>[0]>, Members<Side<'read'>[1]>>,
	Equal<Members<Side<'write'>[0]>, Members<Side<'write'>[1]>>,
	Equal<Members<Side<'events'>[0]>, Members<Side<'events'>[1]>>,
] = [true, true, true]
export const abi: Equal<typeof Next.abi, typeof Today.abi> = true
export const read: Equal<Different<Side<'read'>[0], Side<'read'>[1]>, never> = true
export const write: Equal<Different<Side<'write'>[0], Side<'write'>[1]>, never> = true
`

test("mapped types agree with today's generated types for the same contract", () => {
	const project = createProject(modules, 'solmap')
	const today = todayModule(project)
	const write = (name, text) => writeFileSync(join(project, 'src', name), text)
	write('today.d.ts', today)
	write('parity.ts', parity)
	assert.deepEqual(check(project), { status: 0, codes: [] })
	// The comparison itself must notice a changed output type and a missing function.
	const changed = today.replace(/(function balanceOf\(address account\) view returns \()uint256/, '$1bool')
	assert.notEqual(changed, today)
	write('today.d.ts', changed)
	const lines = () => check(project).codes.map((code) => parity.split('\n')[Number(/:(\d+)/.exec(code)[1]) - 1])
	assert.deepEqual(
		lines().map((line) => /^export const (\w+)/.exec(line)?.[1]),
		['abi', 'read'],
	)
	const missing = today.replace(/"function harvest\([^"]*",? ?/, '')
	assert.notEqual(missing, today)
	write('today.d.ts', missing)
	assert.deepEqual(lines(), [
		'] = [true, true, true]',
		parity.split('\n').find((line) => line.startsWith('export const abi')),
	])
})

const single = (source) => ({
	'contracts/One.sol': source,
	'src/one.ts': "import { One } from '../contracts/One.sol'\nexport const one = One.read.one()\n",
})

test('a contract that the installed solc refuses still has types', () => {
	const files = single(
		'pragma solidity 0.8.26; contract One { function one() external pure returns (uint256) { return 1; } }',
	)
	assert.deepEqual(check(createProject(modules, 'solmap', files)), { status: 0, codes: [] })
	assert.equal(check(createProject(modules, 'solc', files)).status, 2)
})

test('known limit: solmap does not report Solidity that parses but does not compile', () => {
	const files = single('contract One { function one() external pure returns (uint256) { return "text"; } }')
	assert.deepEqual(check(createProject(modules, 'solmap', files)), { status: 0, codes: [] })
	assert.equal(check(createProject(modules, 'solc', files)).status, 2)
})

test('saving a dependency updates the contracts that import it', async () => {
	const project = createProject(modules, 'solmap', {
		'contracts/Base.sol': 'contract Base { function one() external view returns (uint256) {} }',
		'contracts/Child.sol': "import './Base.sol'; contract Child is Base {}",
		'src/child.ts': "import { Child } from '../contracts/Child.sol'\nexport const two = Child.read.two()\n",
	})
	const server = await LanguageServer.start(modules, project)
	try {
		server.open('src/child.ts', readFileSync(join(project, 'src/child.ts'), 'utf8'))
		assert.equal((await server.diagnostics('src/child.ts')).length, 1)
		writeFileSync(
			join(project, 'contracts/Base.sol'),
			'contract Base { function two() external view returns (uint256) {} }',
		)
		server.saved('contracts/Base.sol')
		assert.deepEqual(await server.diagnostics('src/child.ts'), [])
	} finally {
		server.stop()
	}
})

let project
let server
before(async () => {
	project = createProject(modules, 'solmap')
	server = await LanguageServer.start(modules, project)
	server.open('src/index.ts', index)
	server.open('contracts/Vault.sol', vault, 'solidity')
	assert.deepEqual(await server.diagnostics('src/index.ts'), [])
})
after(() => server?.stop())

const target = (result) => {
	const [link] = [result].flat()
	const uri = link.targetUri ?? link.uri
	const range = link.targetSelectionRange ?? link.range
	const text = readFileSync(new URL(uri), 'utf8').split('\n')[range.start.line]
	return {
		file: uri.split('/node_modules/').pop().split('/').slice(-3).join('/'),
		text: text.slice(range.start.character, range.end.character),
		line: text,
	}
}

test('hover shows the Solidity signature and its NatSpec', async () => {
	const { contents } = await server.at('hover', 'src/index.ts', index, 'harvest(owner')
	assert.match(contents.value, /function harvest\(address target, uint256 profit, uint256 loss\)/)
	assert.match(contents.value, /Realises profit or loss for one strategy/)
})

test('signature help names the Solidity parameters', async () => {
	const { signatures } = await server.at('signatureHelp', 'src/index.ts', index, 'harvest(owner', 'harvest('.length)
	assert.match(signatures[0].label, /target: .*profit: .*loss: /)
})

test('go to definition opens the declaration in the .sol file, inherited ones included', async () => {
	const own = target(await server.at('definition', 'src/index.ts', index, 'harvest(owner'))
	assert.equal(own.text, 'harvest')
	assert.match(own.line, /function harvest\(/)
	const inherited = target(await server.at('definition', 'src/index.ts', index, 'balanceOf(owner'))
	assert.equal(inherited.file, 'token/ERC20/ERC20.sol')
	assert.match(inherited.line, /function balanceOf\(address account\)/)
})

test('references from Solidity find the TypeScript uses', async () => {
	const found = await server.at('references', 'contracts/Vault.sol', vault, 'harvest(')
	assert.ok(
		found.some(({ uri }) => uri.endsWith('src/index.ts')),
		JSON.stringify(found),
	)
})

test('an unsaved Solidity edit reaches TypeScript, and an unrelated half-typed line keeps types', async () => {
	const probe = `${index}export const probe = vault.read.fresh(1n)\n`
	server.change('src/index.ts', 2, probe)
	assert.equal((await server.diagnostics('src/index.ts')).length, 1)
	const edit = (text) => vault.replace('function pause()', `${text}\n\n    function pause()`)
	server.change(
		'contracts/Vault.sol',
		2,
		edit('function fresh(uint256 a) external pure returns (uint256) { return a; }'),
	)
	assert.deepEqual(await server.diagnostics('src/index.ts'), [])
	server.change('src/index.ts', 3, index)
	for (const [i, broken] of [
		'function fresh(uint',
		'function fresh(uint256 a) external { if (a',
		'struct Half { uint',
		'"unterminated',
		'/* open',
	].entries()) {
		server.change('contracts/Vault.sol', 3 + i, edit(broken))
		assert.deepEqual(await server.diagnostics('src/index.ts'), [], broken)
	}
	const replace = (from, to) => {
		assert.ok(vault.includes(from), from)
		return vault.replace(from, to)
	}
	const existing = [
		replace('uint256 profit, uint256 loss)', 'uint256 profit, uint256 loss, byt)'),
		replace('bool active;', 'bool active; ui'),
		replace('extensions/ERC4626.sol', 'extensions/ERC46'),
		replace('import {ERC4626} from', 'import {ERC4626'),
		replace('ERC4626, AccessControl, Pausable', 'ERC4626, Acc'),
		replace('is ERC4626, AccessControl, Pausable', 'is'),
	]
	for (const [i, broken] of existing.entries()) {
		server.change('contracts/Vault.sol', 10 + i, broken)
		assert.deepEqual(await server.diagnostics('src/index.ts'), [], `existing code, case ${i}`)
	}
	// What was kept must go once the text is complete without it.
	server.change('contracts/Vault.sol', 19, replace('function harvest(', 'function gather('))
	assert.equal((await server.diagnostics('src/index.ts')).length, 1)
	server.change('contracts/Vault.sol', 20, vault)
	assert.deepEqual(await server.diagnostics('src/index.ts'), [])
})
