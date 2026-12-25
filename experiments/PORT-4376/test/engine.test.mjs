import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createConfirmer } from '../src/confirm.mjs'
import { createEngine } from '../src/engine.mjs'
import { solidity } from '../src/plugin.mjs'
import { root } from './helpers.mjs'

const work = mkdtempSync(path.join(process.env['PORT4376_TMP'] ?? tmpdir(), 'port-4376-'))
let n = 0
const file = (/** @type {string} */ body, name = `T${n++}.sol`) => {
	const p = path.join(work, name)
	writeFileSync(p, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n${body}\n`)
	return p
}
const confirmer = createConfirmer({ from: root })
after(() => confirmer.close())
const fallback = async (/** @type {string} */ id) => ({ code: `solc:${path.basename(id)}`, files: [id] })

test('a correct contract is served at once and confirmed afterwards', async () => {
	const engine = createEngine({ fallback, confirmer })
	const result = await engine.load(file('contract A { uint256 public x; }'))
	assert.equal(result.via, 'front end')
	assert.match(result.code, /export const A = createContract\(_A\);/)
	assert.deepEqual(
		(await engine.settled()).map((v) => v.ok),
		[true],
	)
})

test("an error inside a function body is served, then rejected with solc's message, and an edit clears it", async () => {
	/** @type {any[]} */
	const verdicts = []
	const engine = createEngine({ fallback, confirmer, onVerdict: (v) => verdicts.push(v) })
	const id = file('contract A { function f() external pure returns (uint8) { return "no"; } }', 'Body.sol')
	assert.equal((await engine.load(id)).via, 'front end')
	await assert.rejects(
		engine.settled(),
		/TypeError: Return argument type literal_string "no" is not implicitly convertible[\s\S]*Body\.sol:3/,
	)
	assert.equal(verdicts[0].ok, false)
	file('contract A { function f() external pure returns (uint8) { return 1; } }', 'Body.sol')
	await engine.load(id)
	assert.equal((await engine.settled())[0]?.ok, true)
})

test('negative control: a wrong answer from the front end does not pass confirmation', async () => {
	const id = file('contract A { function f(uint8) external {} }')
	const engine = createEngine({
		fallback,
		confirmer: { confirm: (job) => confirmer.confirm({ ...job, expected: job.expected.replace('uint8', 'uint9') }) },
	})
	await engine.load(id)
	await assert.rejects(engine.settled(), /disagree/)
})

test('an unreadable solc is reported as a failure, not as success', async () => {
	const broken = createConfirmer({ from: path.join(work, 'nowhere', 'x') })
	const engine = createEngine({ fallback, confirmer: broken })
	await engine.load(file('contract A {}'))
	await assert.rejects(engine.settled(), /solc could not run/)
	await broken.close()
})

test('scripts that need bytecode and unsupported files go to solc', async () => {
	const engine = createEngine({ fallback, confirmer })
	assert.deepEqual(await engine.load(file('contract A {}', 'A.s.sol')), {
		code: 'solc:A.s.sol',
		files: [path.join(work, 'A.s.sol')],
		via: 'solc',
		reason: 'bytecode requested',
	})
	assert.equal((await engine.load(file('struct S { uint a; }', 'Only.sol'))).via, 'solc')
	assert.equal((await engine.load(path.join(work, 'Missing.sol'))).via, 'solc')
	assert.deepEqual(await engine.settled(), [])
})

test('an edit to an imported file changes the module', async () => {
	const engine = createEngine({ fallback })
	file('abstract contract Dep { uint256 public one; }', 'Dep.sol')
	const id = file('import "./Dep.sol";\ncontract A is Dep {}')
	const before = await engine.load(id)
	file('abstract contract Dep { uint256 public two; }', 'Dep.sol')
	const next = await engine.load(id)
	assert.match(before.code, /function one\(\)/)
	assert.match(next.code, /function two\(\)/)
	assert.equal(next.files.length, 2)
})

test('confirmations are remembered across processes; rejections and changed inputs are not', async () => {
	const cacheDir = path.join(work, 'confirmed')
	const good = file('contract A { uint8 public x; }')
	const bad = file('contract A { uint8 public x = "no"; }')
	const run = async (/** @type {string} */ id) => {
		const c = createConfirmer({ from: root, cacheDir })
		const engine = createEngine({ fallback, confirmer: c })
		await engine.load(id)
		const ok = await engine.settled().then(
			() => true,
			() => false,
		)
		await c.close()
		return { ok, startedSolc: c.started }
	}
	assert.deepEqual(await run(good), { ok: true, startedSolc: true })
	assert.deepEqual(await run(good), { ok: true, startedSolc: false })
	assert.deepEqual(await run(bad), { ok: false, startedSolc: true })
	assert.deepEqual(await run(bad), { ok: false, startedSolc: true })
	assert.equal(readdirSync(cacheDir).length, 1)
	writeFileSync(
		good,
		'// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract A { uint8 public x = 300; }\n',
	)
	assert.deepEqual(await run(good), { ok: false, startedSolc: true })
})

/** Drives the plugin the way Rollup and Vite do, from inside a project directory. */
const project = (/** @type {Record<string, string>} */ files) => {
	const dir = mkdtempSync(path.join(work, 'project-'))
	for (const [name, text] of Object.entries({
		'node_modules/@tevm/contract/package.json': '{"name":"@tevm/contract","main":"i.js"}',
		'node_modules/@tevm/contract/i.js': '',
		...files,
	})) {
		mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
		writeFileSync(path.join(dir, name), text)
	}
	return dir
}
const build = async (/** @type {string} */ dir, /** @type {string} */ name, command = 'build', solcFrom = root) => {
	const home = process.cwd()
	process.chdir(dir)
	try {
		/** @type {string[]} */
		const log = []
		/** @type {any[]} */
		const overlay = []
		let originals = 0
		const plugin = solidity({
			solcFrom,
			log: (line) => log.push(line),
			original: async () => {
				originals++
				return () => ({ buildStart() {}, load: async () => 'original' })
			},
		})
		plugin.configResolved({ command })
		plugin.configureServer({ ws: { send: (/** @type {any} */ m) => overlay.push(m) } })
		plugin.buildStart()
		const code = await plugin.load.call({ addWatchFile() {} }, path.join(dir, name))
		if (command === 'serve')
			while (!log.some((l) => /^(confirmed|REJECTED)/.test(l))) await new Promise((r) => setTimeout(r, 20))
		return { code, log, overlay, originals, end: () => plugin.buildEnd(undefined) }
	} finally {
		process.chdir(home)
	}
}
const GOOD = 'pragma solidity ^0.8.20;\ncontract A { uint8 public x; }\n'
const BAD = 'pragma solidity ^0.8.20;\ncontract A { uint8 public x; function f() external { missing(); } }\n'
const PLUGIN = '{"compilerOptions":{"plugins":[{"name":"@tevm/ts-plugin"}]}}'

test('a build with a compile error fails, although its module was served early', async () => {
	const good = await build(project({ 'A.sol': GOOD, 'tsconfig.json': PLUGIN }), 'A.sol')
	await good.end()
	assert.equal(good.originals, 0)
	const bad = await build(project({ 'A.sol': BAD, 'tsconfig.json': PLUGIN }), 'A.sol')
	assert.match(bad.code, /createContract/)
	await assert.rejects(bad.end(), /Undeclared identifier/)
})

test("a dev server shows solc's message in the error overlay", async () => {
	const { overlay, end } = await build(project({ 'A.sol': BAD, 'tsconfig.json': PLUGIN }), 'A.sol', 'serve')
	assert.equal(overlay.length, 1)
	assert.match(overlay[0].err.message, /Undeclared identifier/)
	await end()
})

test('remappings.txt with CRLF works; settings the reader does not model use the original', async () => {
	const files = {
		'src/A.sol': 'pragma solidity ^0.8.20;\nimport "@l/L.sol";\ncontract A is L {}\n',
		'lib/l/L.sol': 'pragma solidity ^0.8.20;\nabstract contract L { uint8 public deep; }\n',
	}
	const plain = await build(
		project({ ...files, 'tsconfig.json': PLUGIN, 'remappings.txt': '\r\n@l/=lib/l/\r\n' }),
		'src/A.sol',
	)
	await plain.end()
	assert.match(plain.code, /function deep\(\)/)
	const commented = await build(project({ ...files, 'tsconfig.json': `// a comment\n${PLUGIN}` }), 'src/A.sol')
	assert.equal(commented.code, 'original')
	const own = await build(project({ ...files, 'tevm.config.json': '{}' }), 'src/A.sol')
	assert.equal(own.code, 'original')
})

test('a different or missing solc sends everything to the original', async () => {
	const older = project({ 'A.sol': GOOD, 'node_modules/solc/package.json': '{"name":"solc","version":"0.8.20"}' })
	assert.equal((await build(older, 'A.sol', 'build', `${older}/`)).code, 'original')
	const none = project({ 'A.sol': GOOD })
	const { code, log } = await build(none, 'A.sol', 'build', `${none}/`)
	assert.equal(code, 'original')
	assert.match(log.join('\n'), /solc is not installed/)
})

test('a hand-written sidecar wins over the generated module', async () => {
	const dir = project({ 'A.sol': GOOD, 'A.sol.ts': 'export const A = 1', 'tsconfig.json': PLUGIN })
	assert.ok(existsSync(path.join(dir, 'A.sol.ts')))
	assert.equal((await build(dir, 'A.sol')).code, null)
})
