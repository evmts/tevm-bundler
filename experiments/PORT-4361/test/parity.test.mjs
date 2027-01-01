import assert from 'node:assert/strict'
import { existsSync, globSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { allFiles, createProject, randomConfig, randomSource } from './project.mjs'
import { experiment, javascript, makeRandom, outcome, reference, referenceImports } from './reference.mjs'

const { backend, createGraph } = experiment
// Optional: CURRENT_STACK=FILE.node holds the Rust core of the comparison to the same standard.
const currentStack =
	process.env['CURRENT_STACK'] && createRequire(import.meta.url)(path.resolve(process.env['CURRENT_STACK']))
const rust = { native: 0, declined: 0 }
const checkCurrentStack = (entry, code, { remappings = {}, libs = [] }, expected, label) => {
	if (!currentStack) return
	const pairs = Object.entries(remappings).sort(([a], [b]) => b.length - a.length)
	const modules = currentStack.moduleFactorySync(entry, code, pairs, libs)
	rust[modules ? 'native' : 'declined']++
	if (modules) assert.deepEqual({ modules }, expected, `current stack: ${label}`)
}
const RUNS = Number(process.env['FUZZ_RUNS'] ?? 1500)
const SEED = Number(process.env['FUZZ_SEED'] ?? 4361)

test('every published contract in the corpus gives the reference graph', () => {
	const modulesDirectory = fileURLToPath(new URL('../node_modules', import.meta.url))
	const files = globSync('{@openzeppelin,oz2,oz4,solady,@uniswap,uniswap-periphery}/**/*.sol', {
		cwd: modulesDirectory,
	})
		// Some packages keep build output in directories named after the source file.
		.filter((file) => statSync(path.join(modulesDirectory, file)).isFile())
	assert.ok(files.length > 800, `corpus has ${files.length} files`)
	const graph = createGraph()
	let failures = 0
	for (const file of files) {
		const entry = path.join(modulesDirectory, file)
		const code = readFileSync(entry, 'utf8')
		const expected = reference(entry, code)
		if (expected.error) failures++
		assert.deepEqual(javascript(entry, code), expected, `javascript: ${file}`)
		checkCurrentStack(entry, code, {}, expected, file)
		assert.deepEqual(
			outcome(() => graph.modules(entry, code)),
			expected,
			`${backend.name}: ${file}`,
		)
	}
	console.log(
		`${files.length} entries, ${failures} with the same error as the reference`,
		JSON.stringify(graph.stats()),
	)
})

test(`random projects give the reference result (${RUNS} runs, seed ${SEED})`, () => {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'solgraph-parity-')))
	const cwd = process.cwd()
	const totals = { modules: 0, errors: 0, native: 0, declined: 0 }
	process.chdir(root)
	let tame
	try {
		for (let run = 0; run < RUNS; run++) {
			const random = makeRandom(SEED + run)
			if (run % 10 === 0) tame = createProject(random, root)
			const config = random.chance(0.7) ? tame : randomConfig(random, root)
			const file = random.pick(allFiles)
			const entry = path.join(root, file)
			const code = existsSync(entry) && random.chance(0.8) ? readFileSync(entry, 'utf8') : randomSource(random, file)
			const expected = reference(entry, code, config)
			const label = `seed ${SEED + run} ${JSON.stringify({ entry, ...config })}`
			assert.deepEqual(javascript(entry, code, config), expected, `javascript: ${label}`)
			checkCurrentStack(entry, code, config, expected, label)
			const graph = createGraph(config)
			assert.deepEqual(
				outcome(() => graph.modules(entry, code)),
				expected,
				`${backend.name}: ${label}`,
			)
			const imports = referenceImports(entry, code, config)
			assert.deepEqual(
				outcome(() => new Map(graph.imports(entry, code).entries())),
				imports,
				`imports: ${label}`,
			)
			totals.modules += expected.modules?.length ?? 0
			totals.errors += expected.error ? 1 : 0
			totals[Object.keys(graph.stats().bails).length > 0 ? 'declined' : 'native']++
		}
	} finally {
		process.chdir(cwd)
	}
	assert.ok(totals.modules > RUNS && totals.errors > RUNS / 20, JSON.stringify(totals))
	console.log(JSON.stringify(totals), currentStack ? `current stack ${JSON.stringify(rust)}` : '')
})
