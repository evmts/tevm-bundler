import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import solc from 'solc'
import { createFsHost, createSnapshotHost } from '../src/hosts.js'
import { Linker } from '../src/linker.js'
import { toStandardJson } from '../src/standardJson.js'

const project = (/** @type {Record<string, string>} */ files) => {
	const root = mkdtempSync(path.join(tmpdir(), 'port-4153-test-'))
	for (const [file, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
		writeFileSync(path.join(root, file), text)
	}
	return root
}
const sol = (/** @type {string} */ body, /** @type {string[]} */ ...imports) =>
	`// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\n${imports.map((spec) => `import "${spec}";\n`).join('')}${body}\n`
const link = (/** @type {string} */ root, entry = 'src/App.sol') => new Linker(createFsHost(root)).linkSync([entry])
const targets = (/** @type {import('../src/linker.js').LinkedProject} */ { modules }) =>
	Object.fromEntries(
		[...modules].flatMap(([file, { imports }]) => imports.map(({ spec, target }) => [`${file} -> ${spec}`, target])),
	)
const fails = (/** @type {() => unknown} */ run, /** @type {string} */ code) => {
	/** @type {any} */
	let caught
	assert.throws(run, (error) => {
		caught = error
		return true
	})
	assert.equal(caught.code, code, caught.message)
	return caught
}

/** Compiles with solc and asserts that solc followed every import to the file the linker chose. */
const agreesWithSolc = (/** @type {import('../src/linker.js').LinkedProject} */ linked) => {
	const input = toStandardJson(linked, { outputSelection: { '*': { '': ['ast'], '*': ['abi'] } } })
	const output = JSON.parse(solc.compile(JSON.stringify(input)))
	const errors = (output.errors ?? []).filter((/** @type {any} */ error) => error.severity === 'error')
	assert.deepEqual(errors, [])
	let checked = 0
	for (const [file, { imports }] of linked.modules) {
		const bySolc = output.sources[file].ast.nodes
			.filter((/** @type {any} */ node) => node.nodeType === 'ImportDirective')
			.map((/** @type {any} */ node) => node.absolutePath)
		assert.deepEqual([...new Set(bySolc)].sort(), [...new Set(imports.map(({ target }) => target))].sort())
		checked += bySolc.length
	}
	return checked
}

const diamond = {
	'src/App.sol': sol('contract App {}', 'a/A.sol', 'b/B.sol'),
	'lib/a/src/A.sol': sol('contract A is DepOne {}', 'dep/Dep.sol'),
	'lib/a/lib/dep/src/Dep.sol': sol('contract DepOne {}'),
	'lib/b/src/B.sol': sol('contract B is DepTwo {}', 'dep/Dep.sol'),
	'lib/b/lib/dep/src/Dep.sol': sol('contract DepTwo {}'),
}

test('each library gets its own dependency version and solc agrees', () => {
	const linked = link(project(diamond))
	assert.equal(targets(linked)['lib/a/src/A.sol -> dep/Dep.sol'], 'lib/a/lib/dep/src/Dep.sol')
	assert.equal(targets(linked)['lib/b/src/B.sol -> dep/Dep.sol'], 'lib/b/lib/dep/src/Dep.sol')
	assert.equal(agreesWithSolc(linked), 4)
})

test('sources reach solc byte for byte', () => {
	const root = project(diamond)
	const { sources } = toStandardJson(link(root))
	for (const [file, text] of Object.entries(diamond)) assert.equal(sources[file]?.content, text)
})

test('identical copies become one type, and different versions stay apart', () => {
	const shared = 'interface I { function f() external; }'
	const files = {
		'src/App.sol': sol('contract App { function go(B b, I i) external { b.use(i); } }', 'dep/I.sol', 'b/B.sol'),
		'lib/dep/src/I.sol': sol(shared, './J.sol'),
		'lib/dep/src/J.sol': sol('interface J {}'),
		'lib/b/src/B.sol': sol('contract B { function use(I i) external { i.f(); } }', 'dep/I.sol'),
		'lib/b/lib/dep/src/I.sol': sol(shared, './J.sol'),
		'lib/b/lib/dep/src/J.sol': sol('interface J {}'),
	}
	const same = link(project(files))
	assert.deepEqual([...same.merged.keys()].sort(), ['lib/b/lib/dep/src/I.sol', 'lib/b/lib/dep/src/J.sol'])
	agreesWithSolc(same)

	// I.sol is still identical, but it imports a different J.sol, so neither may be merged.
	const differs = link(project({ ...files, 'lib/b/lib/dep/src/J.sol': sol('interface J { function g() external; }') }))
	assert.equal(differs.merged.size, 0)
})

test('a cycle that spans two identical copies is merged', () => {
	const copy = (/** @type {string} */ at) => ({
		[`${at}/src/X.sol`]: sol('contract X {}', './Y.sol'),
		[`${at}/src/Y.sol`]: sol('contract Y {}', './X.sol'),
	})
	const linked = link(
		project({
			'src/App.sol': sol('contract App {}', 'dep/X.sol', 'b/B.sol'),
			'lib/b/src/B.sol': sol('contract B is Y {}', 'dep/Y.sol'),
			...copy('lib/dep'),
			...copy('lib/b/lib/dep'),
		}),
	)
	assert.equal(linked.merged.size, 2)
	agreesWithSolc(linked)
})

test('a contextual root remapping overrides what the library declares', () => {
	const root = project({
		...diamond,
		'lib/a/remappings.txt': 'dep/=lib/dep/src/\n',
		'lib/b/src/B.sol': sol('contract B is DepOne {}', 'dep/Dep.sol'),
		'remappings.txt': 'lib/b/:dep/=lib/a/lib/dep/src/\n',
	})
	const linked = link(root)
	assert.equal(targets(linked)['lib/b/src/B.sol -> dep/Dep.sol'], 'lib/a/lib/dep/src/Dep.sol')
	agreesWithSolc(linked)
})

test('a library without its own copy uses the one at the root', () => {
	const linked = link(
		project({
			'src/App.sol': sol('contract App {}', 'a/A.sol'),
			'lib/a/src/A.sol': sol('contract A is Dep {}', '@scope/dep/Dep.sol'),
			'lib/dep-repo/contracts/package.json': '{ "name": "@scope/dep" }',
			'lib/dep-repo/contracts/Dep.sol': sol('contract Dep {}'),
		}),
	)
	assert.equal(targets(linked)['lib/a/src/A.sol -> @scope/dep/Dep.sol'], 'lib/dep-repo/contracts/Dep.sol')
	agreesWithSolc(linked)
})

test('symlinked node_modules, as pnpm writes them', () => {
	const store = 'node_modules/.pnpm'
	const root = project({
		'src/App.sol': sol('contract App {}', 'a/A.sol', 'dep/D.sol'),
		[`${store}/a@1/node_modules/a/A.sol`]: sol('contract A is DOld {}', 'dep/D.sol'),
		[`${store}/dep@1/node_modules/dep/D.sol`]: sol('contract DOld {}'),
		[`${store}/dep@2/node_modules/dep/D.sol`]: sol('contract DNew {}'),
	})
	symlinkSync('.pnpm/a@1/node_modules/a', path.join(root, 'node_modules/a'))
	symlinkSync('.pnpm/dep@2/node_modules/dep', path.join(root, 'node_modules/dep'))
	symlinkSync('../../dep@1/node_modules/dep', path.join(root, `${store}/a@1/node_modules/dep`))
	const linked = link(root)
	assert.equal(targets(linked)['src/App.sol -> dep/D.sol'], `${store}/dep@2/node_modules/dep/D.sol`)
	assert.equal(
		targets(linked)[`${store}/a@1/node_modules/a/A.sol -> dep/D.sol`],
		`${store}/dep@1/node_modules/dep/D.sol`,
	)
	agreesWithSolc(linked)
})

test('refuses instead of guessing', () => {
	const app = { 'src/App.sol': sol('contract App {}', '@x/dep/D.sol') }
	const named = { 'package.json': '{ "name": "@x/dep" }' }
	const two = fails(
		() =>
			link(
				project({
					...app,
					'lib/one/package.json': named['package.json'],
					'lib/one/D.sol': sol('contract D {}'),
					'lib/two/package.json': named['package.json'],
					'lib/two/D.sol': sol('contract D {}'),
				}),
			),
		'AMBIGUOUS',
	)
	assert.deepEqual(two.candidates, ['lib/one/D.sol', 'lib/two/D.sol'])

	const unnamed = fails(() => link(project({ ...app, 'lib/other/src/D.sol': sol('contract D {}') })), 'UNRESOLVED')
	assert.deepEqual(unnamed.candidates, ['@x/dep/=lib/other/src/'])

	fails(() => link(project({ ...app, 'remappings.txt': '@x/dep/=lib/gone/\n', 'lib/one/D.sol': '' })), 'UNRESOLVED')
	fails(() => link(project({ ...app, 'remappings.txt': 'nonsense\n' })), 'INVALID_CONFIG')
	fails(() => link(project({ ...app, 'foundry.toml': '[profile.default\n' })), 'INVALID_CONFIG')
})

test('never leaves the project', () => {
	const outside = project({ 'S.sol': sol('contract S {}') })
	fails(() => link(project({ 'src/App.sol': sol('contract App {}', '../../S.sol') })), 'ESCAPES_PROJECT')
	const remapped = { 'src/App.sol': sol('contract App {}', 'd/../../S.sol'), 'remappings.txt': 'd/=lib/d/\n' }
	fails(() => link(project({ ...remapped, 'S.sol': '' })), 'ESCAPES_PROJECT')
	const absolute = { 'src/App.sol': sol('contract App {}', 'd/S.sol'), 'remappings.txt': `d/=${outside}/\n` }
	fails(() => link(project(absolute)), 'ESCAPES_PROJECT')
	const linked = project({ 'src/App.sol': sol('contract App {}', 'd/S.sol'), 'lib/keep': '' })
	symlinkSync(outside, path.join(linked, 'lib/d'))
	fails(() => link(linked), 'ESCAPES_PROJECT')
})

test('a snapshot links like a checkout and rejects altered contents', async () => {
	const manifest = Object.fromEntries(
		Object.entries(diamond).map(([file, text]) => [file, createHash('sha256').update(text).digest('hex')]),
	)
	const blobs = new Map(Object.values(diamond).map((text) => [createHash('sha256').update(text).digest('hex'), text]))
	const remote = await new Linker(
		createSnapshotHost(manifest, async (hash) => Buffer.from(blobs.get(hash) ?? '')),
	).link(['src/App.sol'])
	assert.deepEqual(toStandardJson(remote), toStandardJson(link(project(diamond))))
	const altered = createSnapshotHost(manifest, async (hash) => Buffer.from(`${blobs.get(hash)} `))
	await assert.rejects(new Linker(altered).link(['src/App.sol']), /integrity failure/)
})

test('a library installed while running is found, and a removed one is forgotten', () => {
	const root = project({ 'src/App.sol': sol('contract App {}', '@x/dep/D.sol'), 'lib/other/src/O.sol': sol('') })
	const linker = new Linker(createFsHost(root))
	fails(() => linker.linkSync(['src/App.sol']), 'UNRESOLVED')
	mkdirSync(path.join(root, 'lib/fresh'))
	writeFileSync(path.join(root, 'lib/fresh/package.json'), '{ "name": "@x/dep" }')
	writeFileSync(path.join(root, 'lib/fresh/D.sol'), sol('contract D {}'))
	linker.changed('lib/fresh')
	assert.equal(targets(linker.linkSync(['src/App.sol']))['src/App.sol -> @x/dep/D.sol'], 'lib/fresh/D.sol')
	unlinkSync(path.join(root, 'lib/fresh/package.json'))
	linker.changed('lib/fresh/package.json')
	fails(() => linker.linkSync(['src/App.sol']), 'UNRESOLVED')
})

test('after any edit the incremental answer equals a fresh one', () => {
	let seed = 4153
	const random = (/** @type {number} */ below) => {
		seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
		return (seed >>> 8) % below
	}
	const pick = (/** @type {readonly string[]} */ items) => /** @type {string} */ (items[random(items.length)])
	const dirs = ['src', 'lib/a/src', 'lib/b/src', 'lib/a/lib/b/src', 'lib/b/lib/c/src', 'lib/c', 'node_modules/@s/c']
	const initialFiles = dirs.flatMap((dir) => ['X.sol', 'Y.sol'].map((name) => `${dir}/${name}`))
	// These directories do not exist at first.
	const files = [...initialFiles, 'lib/late/X.sol', 'lib/a/lib/late/X.sol']
	const specs = ['a/X.sol', 'b/Y.sol', 'b/X.sol', 'c/X.sol', 'c/Y.sol', '@s/c/X.sol', './Y.sol']
	const configs = [
		'remappings.txt',
		'lib/a/remappings.txt',
		'lib/b/foundry.toml',
		'lib/late/package.json',
		'foundry.toml',
	]
	const outcome = (/** @type {() => import('../src/linker.js').LinkedProject} */ run) => {
		try {
			return JSON.stringify(toStandardJson(run()))
		} catch (error) {
			return String(error)
		}
	}
	let linkedCount = 0
	let reused = 0
	const seen = new Set()
	for (let round = 0; round < 12; round++) {
		const source = () => sol('', ...Array.from({ length: random(3) }, () => pick(specs)))
		const initial = Object.fromEntries(initialFiles.map((file) => [file, source()]))
		const root = project({ ...initial, 'src/App.sol': sol('', 'a/X.sol', 'b/Y.sol') })
		const incremental = new Linker(createFsHost(root))
		const present = new Set([...initialFiles, 'src/App.sol'])
		for (let step = 0; step < 100; step++) {
			const file = random(5) === 0 ? pick(configs) : pick(files)
			if (present.has(file) && random(4) === 0) {
				unlinkSync(path.join(root, file))
				present.delete(file)
			} else {
				const text = file.endsWith('.txt')
					? pick(['c/=lib/c/\n', 'b/=lib/b/src/\n', 'lib/a/:c/=lib/c/\n', ''])
					: file.endsWith('.toml')
						? pick(['[profile.default]\nsrc = "."\n', '[profile.default]\nlibs = ["lib", "src"]\n', ''])
						: file.endsWith('.json')
							? pick(['{ "name": "@s/c" }', '{}'])
							: source()
				mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
				writeFileSync(path.join(root, file), text)
				present.add(file)
			}
			incremental.changed(file)
			const before = incremental.memo.computed
			const fresh = new Linker(createFsHost(root))
			const expected = outcome(() => fresh.linkSync(['src/App.sol']))
			assert.equal(
				outcome(() => incremental.linkSync(['src/App.sol'])),
				expected,
				`round ${round}, step ${step}, ${file}`,
			)
			if (incremental.memo.computed - before < fresh.memo.computed) reused++
			if (!expected.startsWith('LinkError')) linkedCount++
			seen.add(expected)
		}
	}
	// Guard against a vacuous run: both outcomes have to occur, over many different graphs, with real reuse.
	assert.ok(linkedCount > 100 && linkedCount < 1100, `linked ${linkedCount}`)
	assert.ok(seen.size > 50, `distinct outcomes ${seen.size}`)
	assert.ok(reused > 1000, `reused ${reused}`)
})
