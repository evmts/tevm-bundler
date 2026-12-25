'use strict'

// Compares the candidate with the real native addon, built from packages/resolutions-rs:
//
//   PORT_4358_NATIVE=/path/to/addon.node node --test test/*.test.cjs
//
// PORT_4358_SOURCES can name a directory of real Solidity files, such as @openzeppelin/contracts.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { BROKEN_IMPORTS, createRandom, project } = require('./generate.cjs')

const native = process.env.PORT_4358_NATIVE && require(path.resolve(process.env.PORT_4358_NATIVE))
const skip = native ? false : 'set PORT_4358_NATIVE to the original addon'
const library = path.resolve(__dirname, '../src')
const candidate = require(path.join(library, 'index.cjs'))
const PROJECTS = Number(process.env.PORT_4358_PROJECTS || 400)

const temporary = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'port-4358-')))

// The original returns keys in random order, so graphs are compared as sorted entries.
const comparable = (graph) => Object.entries(graph).sort(([a], [b]) => (a < b ? -1 : 1))

const outcome = async (call) => {
	try {
		return { value: await call() }
	} catch (error) {
		return { error }
	}
}

const isEqual = (a, b) => {
	try {
		assert.deepEqual(a, b)
		return true
	} catch {
		return false
	}
}

// When one file is reached through two spellings, the original keeps whichever task finished first,
// so its result varies between runs. A graph is then right if the original also produces it.
const nativeAlsoReturns = async (graph, args) => {
	const results = new Set()
	for (let attempt = 0; attempt < 200; attempt++) {
		const result = comparable(await native.moduleFactoryJs(...args))
		if (isEqual(result, graph)) return true
		results.add(JSON.stringify(result))
		if (attempt === 20 && results.size === 1) return false
	}
	return false
}

const countDifferences = async (implementation, projects) => {
	let differences = 0
	let unstable = 0
	for (const { entry, code, remappings, libs } of projects) {
		for (const name of ['moduleFactoryJs', 'resolveImportsJs']) {
			const expected = await outcome(() => native[name](entry, code, remappings, libs))
			const actual = await outcome(() => implementation[name](entry, code, remappings, libs))
			assert.equal(expected.error, undefined, 'the generator must only produce graphs that the original accepts')
			if (actual.error) differences++
			else if (name === 'resolveImportsJs') differences += isEqual(actual.value, expected.value) ? 0 : 1
			else if (!isEqual(comparable(actual.value), comparable(expected.value))) {
				if (await nativeAlsoReturns(comparable(actual.value), [entry, code, remappings, libs])) unstable++
				else differences++
			}
		}
	}
	return { differences, unstable }
}

const randomProjects = (count) => {
	const root = temporary()
	return Array.from({ length: count }, (_, seed) => project(createRandom(seed), path.join(root, String(seed))))
}

test('random graphs match the native addon exactly', { skip }, async (t) => {
	const projects = randomProjects(PROJECTS)
	const { differences, unstable } = await countDifferences(candidate, projects)
	assert.equal(differences, 0)
	const modules = await Promise.all(projects.map((p) => native.moduleFactoryJs(p.entry, p.code, p.remappings, p.libs)))
	t.diagnostic(`${projects.length} projects, ${modules.reduce((sum, m) => sum + Object.keys(m).length, 0)} modules`)
	t.diagnostic(
		`${unstable} projects where the original varies between runs and the candidate matches one of its results`,
	)
})

test('malformed import statements are rejected by both', { skip }, async () => {
	const file = path.join(temporary(), 'Entry.sol')
	for (const code of BROKEN_IMPORTS) {
		for (const implementation of [native, candidate]) {
			const { error } = await outcome(() => implementation.resolveImportsJs(file, code))
			assert.ok(error, `${implementation === native ? 'native' : 'candidate'} accepted ${JSON.stringify(code)}`)
		}
	}
})

test('escaping a remapping target is rejected by both', { skip }, async () => {
	const root = temporary()
	fs.mkdirSync(path.join(root, 'target'))
	fs.mkdirSync(path.join(root, 'secret'))
	fs.writeFileSync(path.join(root, 'secret/S.sol'), '')
	fs.symlinkSync('../secret', path.join(root, 'target/link'))
	fs.symlinkSync('../missing', path.join(root, 'target/dangling'))
	const remappings = [['@t/', path.join(root, 'target')]]
	for (const specifier of ['@t/../secret/S.sol', '@t/link/S.sol', '@t/link/Missing.sol', '@t/dangling/S.sol']) {
		for (const implementation of [native, candidate]) {
			const call = implementation.resolveImportsJs(path.join(root, 'E.sol'), `import "${specifier}";`, remappings)
			assert.ok((await outcome(() => call)).error, specifier)
		}
	}
})

test('real sources match the native addon exactly', { skip: skip || !process.env.PORT_4358_SOURCES }, async (t) => {
	const root = fs.realpathSync(process.env.PORT_4358_SOURCES)
	const collect = (directory) =>
		fs.readdirSync(directory, { withFileTypes: true }).flatMap((item) => {
			const file = path.join(directory, item.name)
			return item.isDirectory() ? collect(file) : file.endsWith('.sol') ? [file] : []
		})
	const files = collect(root)
	const code = files.map((file) => `import "./${path.relative(root, file)}";\n`).join('')
	const entry = path.join(root, 'Everything.sol')
	const actual = comparable(await candidate.moduleFactoryJs(entry, code))
	assert.deepEqual(actual, comparable(await native.moduleFactoryJs(entry, code)))
	t.diagnostic(`${actual.length} modules`)
})

// Each mutation removes one rule. If the comparison above cannot see it, that test proves nothing.
const MUTATIONS = [
	['scan.cjs', 'if (next === STAR) {', 'if (next === STAR && false) {'],
	['scan.cjs', 'if (cr !== -1 && cr < end) end = cr', ''],
	['scan.cjs', "if (kind === '\\n') continue", ''],
	['scan.cjs', "if (lexer.word() !== 'import') {", "if (!lexer.word().startsWith('import')) {"],
	['scan.cjs', '|| char === quote) encoded', ') encoded'],
	['resolve.cjs', '.sort((a, b) => b[0].length - a[0].length)', ''],
	['resolve.cjs', 'if (found !== undefined) found = this.real(found)', ''],
	['resolve.cjs', "else if (part !== '' && part !== '.')", "else if (part !== '')"],
	['index.cjs', 'new Set([pathKey(filePath)])', 'new Set([filePath])'],
	['index.cjs', 'const key = pathKey(imported)', 'const key = imported'],
]

test('control: the comparison notices a broken implementation', { skip }, async (t) => {
	const projects = randomProjects(60)
	for (const [file, from, to] of MUTATIONS) {
		const copy = temporary()
		for (const name of fs.readdirSync(library)) {
			const text = fs.readFileSync(path.join(library, name), 'utf8')
			if (name === file) assert.equal(text.split(from).length, 2, `mutation target must occur once: ${from}`)
			// The function form keeps `$` in the replacement literal.
			fs.writeFileSync(path.join(copy, name), name === file ? text.replace(from, () => to) : text)
		}
		const { differences } = await countDifferences(require(path.join(copy, 'index.cjs')), projects)
		t.diagnostic(`${differences} differences without: ${from}`)
		assert.ok(differences > 0, `undetected mutation: ${from}`)
	}
})
