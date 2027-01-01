'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout: sleep } = require('node:timers/promises')
const { ImportGraph, moduleFactoryJs, resolveImportsJs } = require('../src/index.cjs')
const { project, put, randomFrom } = require('./support.cjs')

const importing = (...paths) => paths.map((p) => `import "${p}";\n`).join('')

test('the drop-in functions return what the native ones do', async () => {
	const root = project({ 'src/A.sol': 'contract A {}', 'node_modules/p/B.sol': 'contract B {}' })
	const main = path.join(root, 'src/Main.sol')
	const code = `import './A.sol'; import {B} from "p/B.sol";`
	const [a, b] = [path.join(root, 'src/A.sol'), path.join(root, 'node_modules/p/B.sol')]
	assert.deepEqual(await moduleFactoryJs(main, code), {
		[main]: { id: main, rawCode: code, code: `import '${a}'; import {B} from "${b}";`, importedIds: [a, b] },
		[a]: { id: a, rawCode: 'contract A {}', code: 'contract A {}', importedIds: [] },
		[b]: { id: b, rawCode: 'contract B {}', code: 'contract B {}', importedIds: [] },
	})
	assert.deepEqual(await resolveImportsJs(main, code, null, undefined), [
		{ original: './A.sol', absolute: a, updated: a },
		{ original: 'p/B.sol', absolute: b, updated: b },
	])
	await assert.rejects(
		moduleFactoryJs(main, importing('./Missing.sol')),
		/Missing\.sol imported by .*Main\.sol: ENOENT/,
	)
	await assert.rejects(resolveImportsJs(main, importing('x/1.sol', 'x/2.sol')), /x\/1\.sol[\s\S]*x\/2\.sol/)
})

test('the longest remapping wins, libs hold packages, and cycles end', () => {
	const root = project({
		'Main.sol': importing('pkg/A.sol', 'pkg/v2/B.sol', 'lone/C.sol', './Main.sol'),
		'one/A.sol': importing('../Main.sol'),
		'two/B.sol': '',
		'lib/lone/C.sol': '',
	})
	const graph = new ImportGraph({
		remappings: [
			['pkg/', path.join(root, 'one')],
			['pkg/v2/', path.join(root, 'two')],
			['pkg/v2/', path.join(root, 'ignored')],
		],
		libs: [path.join(root, 'lib')],
	})
	graph.build(path.join(root, 'Main.sol'))
	const names = [...graph.modules.keys()].map((id) => path.relative(root, id))
	assert.deepEqual(names, ['Main.sol', 'one/A.sol', 'two/B.sol', 'lib/lone/C.sol'])
})

test('a remapped import cannot leave its target, by text or by link', () => {
	const root = project({
		'lib/In.sol': '',
		'secret/S.sol': '',
		'lib/inside.sol': '-> In.sol',
		'lib/file.sol': '-> ../secret/S.sol',
		'lib/dir': '-> ../secret',
		'lib/broken.sol': '-> nowhere',
		'linked-lib': '-> lib',
	})
	for (const target of ['lib', 'linked-lib']) {
		const build = (specifier) =>
			new ImportGraph({ remappings: [['l/', path.join(root, target)]] }).build(
				path.join(root, 'M.sol'),
				importing(specifier),
			)
		build('l/In.sol')
		build('l/x/../In.sol')
		build('l/inside.sol')
		for (const bad of ['l/../secret/S.sol', 'l/x/../../secret/S.sol', 'l/file.sol', 'l/dir/S.sol', 'l/broken.sol']) {
			assert.throws(() => build(bad), /leaves its remapping target/, `${target} ${bad}`)
		}
	}
})

test('one package linked into two places is one module', () => {
	const root = project({
		'Main.sol': importing('p/P.sol', './sub/S.sol'),
		'sub/S.sol': importing('p/P.sol'),
		'store/p/P.sol': '',
		'node_modules/p': '-> ../store/p',
		'sub/node_modules/p': '-> ../../store/p',
	})
	const graph = new ImportGraph()
	graph.build(path.join(root, 'Main.sol'))
	assert.equal(graph.modules.size, 3)
})

test('refresh sees an edit that keeps size and modification time', async () => {
	const root = project({ 'Main.sol': importing('./A.sol'), 'A.sol': 'contract A0 {}' })
	const file = path.join(root, 'A.sol')
	const past = new Date(Date.now() - 60_000)
	const write = (code) => {
		fs.writeFileSync(file, code)
		fs.utimesSync(file, past, past)
	}
	write('contract A1 {}')
	const graph = new ImportGraph()
	graph.build(path.join(root, 'Main.sol'))
	for (const [code, wait] of [
		['contract A2 {}', 0],
		// After a pause the timestamps alone vouch for the file, and only the change time moved.
		['contract A3 {}', 100],
	]) {
		await sleep(wait)
		assert.deepEqual(graph.refresh(), { changed: [], removed: [] })
		write(code)
		assert.deepEqual(graph.refresh(), { changed: [file], removed: [] })
		assert.equal(graph.modules.get(file).rawCode, code)
	}
})

test('refresh sees a nearer package, a retargeted link and a deleted file', () => {
	const root = project({
		'src/Main.sol': importing('p/P.sol', 'l/L.sol'),
		'node_modules/p/P.sol': 'contract Far {}',
		'lib/L.sol': '',
		'outside.sol': '',
	})
	const graph = new ImportGraph({ remappings: [['l/', path.join(root, 'lib')]] })
	graph.build(path.join(root, 'src/Main.sol'))

	const near = path.join(root, 'src/node_modules/p/P.sol')
	put(near, 'contract Near {}')
	assert.deepEqual(graph.refresh().removed, [path.join(root, 'node_modules/p/P.sol')])
	assert.ok(graph.modules.has(near))

	const kept = graph.modules
	fs.renameSync(path.join(root, 'lib/L.sol'), path.join(root, 'moved.sol'))
	assert.throws(() => graph.refresh(), /ENOENT/)
	assert.equal(graph.modules, kept, 'a failed build keeps the last good graph')
	put(path.join(root, 'lib/L.sol'), '-> ../outside.sol')
	assert.throws(() => graph.refresh(), /leaves its remapping target/)
})

test('unsaved text replaces the file until it is dropped', () => {
	const root = project({ 'Main.sol': importing('./A.sol'), 'A.sol': 'contract A {}', 'B.sol': '' })
	const [main, a, b] = ['Main.sol', 'A.sol', 'B.sol'].map((name) => path.join(root, name))
	const graph = new ImportGraph()
	graph.build(main)
	assert.deepEqual(graph.update(a, 'contract A { }'), { changed: [a], removed: [] })
	assert.deepEqual(graph.update(a, importing('./B.sol')), { changed: [b, a].sort(), removed: [] })
	assert.throws(() => graph.update(a, importing('./Typing')), /ENOENT/)
	assert.deepEqual(graph.update(a, undefined).removed, [b])
	assert.equal(graph.modules.get(a).code, 'contract A {}')
})

/** A second opinion that reads a model of the project instead of the disk. */
function expectedGraph(entry, contents) {
	const modules = new Map()
	const queue = [entry]
	for (const id of queue) {
		if (modules.has(id)) continue
		const rawCode = contents.get(id)
		if (rawCode === undefined) return undefined
		const importedIds = []
		if (rawCode.includes('\\q')) return undefined
		const code = rawCode.replace(/^import "(.*)";$/gm, (_, specifier) => {
			const local = path.join(path.dirname(id), specifier)
			let found = local
			if (!specifier.startsWith('.')) {
				const root = path.dirname(entry)
				const places = [path.dirname(id), root].map((dir) => path.join(dir, 'node_modules', specifier))
				found = places.find((place) => contents.has(place)) ?? 'missing'
			}
			importedIds.push(found)
			return `import "${found}";`
		})
		modules.set(id, { id, rawCode, code, importedIds })
		queue.push(...importedIds)
	}
	return modules
}

test('after any series of edits the graph equals one computed from scratch', () => {
	let failures = 0
	let successes = 0
	for (let seed = 0; seed < 60; seed++) {
		const random = randomFrom(seed)
		const names = ['Main.sol', 'A.sol', 'B.sol', 'd/C.sol', 'd/D.sol', 'node_modules/p/P.sol', 'd/node_modules/p/P.sol']
		const source = (name) => {
			const imports = Array.from({ length: random.below(4) }, () => {
				const target = random.chance(0.04) ? 'Missing.sol' : random.pick([...names.slice(0, 5), 'p'])
				if (target === 'p') return 'p/P.sol'
				if (random.chance(0.02)) return './bad\\q.sol'
				const relative = path.relative(path.dirname(name), target)
				return relative.startsWith('.') ? relative : `./${relative}`
			})
			return `${name.includes('node_modules') ? '' : importing(...imports)}contract C${random.below(10)} {}\n`
		}
		const initial = Object.fromEntries(names.slice(0, 6).map((name) => [name, source(name)]))
		const root = project(initial)
		const at = (name) => path.join(root, name)
		const disk = new Map(Object.entries(initial).map(([name, code]) => [at(name), code]))
		const unsaved = new Map()
		const graph = new ImportGraph()

		const compare = (action, label) => {
			const expected = expectedGraph(at('Main.sol'), new Map([...disk, ...unsaved]))
			let error
			try {
				action()
			} catch (caught) {
				error = caught
			}
			if (expected === undefined) {
				failures++
				assert.ok(error, `seed ${seed}, ${label}: expected a failure`)
			} else {
				successes++
				assert.equal(error, undefined, `seed ${seed}, ${label}: ${error?.message}`)
				const byId = ([a], [b]) => (a < b ? -1 : 1)
				assert.deepEqual([...graph.modules].sort(byId), [...expected].sort(byId), `seed ${seed}, ${label}`)
			}
		}
		compare(() => graph.build(at('Main.sol')), 'build')
		for (let step = 0; step < 40; step++) {
			const name = random.pick(names)
			const code = source(name)
			if (random.chance(0.4)) {
				put(at(name), code)
				disk.set(at(name), code)
				compare(() => graph.refresh(), `step ${step}, write ${name}`)
			} else if (disk.has(at(name))) {
				const text = random.chance(0.3) ? undefined : code
				if (text === undefined) unsaved.delete(at(name))
				else unsaved.set(at(name), text)
				compare(() => graph.update(at(name), text), `step ${step}, edit ${name}`)
			}
		}
	}
	assert.ok(successes > 500 && failures > 200, `${successes} successes, ${failures} failures`)
})
