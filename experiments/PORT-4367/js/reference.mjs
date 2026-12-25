// Runs the TypeScript packages that every Tevm bundler plugin uses today, from this repository's source.
// Usage: node reference.mjs <repo>/packages <project> <graph|fill|warm> [--entries=LIST] [--graph=OUT.json] [prefix=target]...
//   graph  resolves every entry with @tevm/resolutions
//   fill   does the same and writes @tevm/bundler-cache, as a first build does
//   warm   asks @tevm/bundler-cache whether each entry is still fresh, as every later build does

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [packages, projectPath, mode, ...rest] = process.argv.slice(2)
const option = (name) => rest.find((word) => word.startsWith(name))?.slice(name.length)
const list = option('--entries=') ?? 'entries.txt'
const graphFile = option('--graph=')
const maps = rest.filter((word) => !word.startsWith('--'))
const project = resolve(projectPath)
const load = (path) => import(pathToFileURL(join(resolve(packages), path)).href)
// The same adapter as packages/unplugin/src/fao.js.
const fao = {
	readFile,
	readFileSync,
	writeFile,
	writeFileSync,
	existsSync,
	statSync,
	stat,
	mkdir,
	mkdirSync,
	exists: (path) =>
		access(path).then(
			() => true,
			() => false,
		),
}
const entries = readFileSync(join(project, list), 'utf8').split('\n')
const remappings = Object.fromEntries(
	maps.map((map) => map.split('=')).map(([prefix, target]) => [prefix, `${resolve(project, target)}/`]),
)
const { createCache } = await load('bundler-cache/src/index.js')
const cache = createCache(join(project, '.tevm'), fao, project)
const totals = { mode, entries: entries.length, modules: 0, hits: 0 }
const ids = new Set()
const graphs = {}
let resolveUs = 0
if (mode === 'warm') {
	const start = performance.now()
	for (const entry of entries) {
		const hit = await cache.readArtifacts(join(project, entry))
		if (hit) totals.hits++
	}
	resolveUs = (performance.now() - start) * 1000
} else {
	const { moduleFactory } = await load('resolutions/src/index.js')
	const effect = createRequire(join(resolve(packages), 'x.js')).resolve('effect/package.json')
	const { runPromise } = await import(pathToFileURL(join(dirname(effect), 'dist/esm/Effect.js')).href)
	for (const entry of entries) {
		const path = join(project, entry)
		const start = performance.now()
		const modules = await runPromise(moduleFactory(path, readFileSync(path, 'utf8'), remappings, [], fao, false))
		resolveUs += (performance.now() - start) * 1000
		totals.modules += modules.size
		for (const id of modules.keys()) ids.add(id)
		graphs[entry] = Object.fromEntries(modules)
		if (mode === 'fill') {
			// The cache takes its list of files from the solc input. Compiler output is left out: this measures freshness.
			const sources = Object.fromEntries([...modules].map(([id, { code }]) => [id, { content: code }]))
			await cache.writeArtifacts(path, { artifacts: {}, solcInput: { sources }, modules: Object.fromEntries(modules) })
		}
	}
}
if (graphFile) writeFileSync(graphFile, JSON.stringify(graphs))
console.log(JSON.stringify({ design: 'typescript', ...totals, ids: ids.size, roundUs: [Math.round(resolveUs)] }))
