// The user's task, written once for every contestant: print the entry files whose import graph
// reaches a changed file. Usage: affected.mjs <kind> <implementation path> <changed file> <root>...
//
// `graph`   the implementation answers the whole question in one call
// `today`   @tevm/resolutions-rs as it is: walk the graph here, one resolveImportsJs per file
// `ts`      @tevm/resolutions as it is: the same walk over its synchronous resolveImports, which the
//          package does not export, so this is faster than what a user can do with it today
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const [kind, implementation, changed, ...roots] = process.argv.slice(2)
const require = createRequire(import.meta.url)

const expand = (root) => {
	if (!statSync(root).isDirectory()) return [root]
	return readdirSync(root, { withFileTypes: true }).flatMap((item) => {
		const path = join(root, item.name)
		if (item.isDirectory()) return item.name === 'node_modules' || item.name.startsWith('.') ? [] : expand(path)
		return item.name.endsWith('.sol') && item.name !== '.sol' ? [path] : []
	})
}

const walk = async (resolveImports) => {
	const entries = roots.flatMap((root) => expand(resolve(root)))
	const importers = new Map(entries.map((entry) => [entry, []]))
	const marked = new Set()
	let level = entries
	while (level.length > 0) {
		const next = []
		const load = async (file) => {
			try {
				for (const { absolute } of await resolveImports(file, readFileSync(file, 'utf8'))) {
					const known = importers.get(absolute)
					if (known) known.push(file)
					else {
						importers.set(absolute, [file])
						next.push(absolute)
					}
				}
			} catch {
				marked.add(file)
			}
		}
		await Promise.all(level.map(load))
		level = next
	}
	const target = resolve(changed)
	if (importers.has(target)) marked.add(target)
	for (const file of marked) for (const importer of importers.get(file)) marked.add(importer)
	return entries.filter((entry) => marked.has(entry))
}

const run = async () => {
	if (kind === 'today') {
		const { resolveImportsJs } = require(implementation)
		return walk((file, code) => resolveImportsJs(file, code, [], []))
	}
	if (kind === 'ts') {
		const { resolveImports } = await import(join(implementation, 'src/resolveImports.js'))
		const { runSync } = await import(join(implementation, 'node_modules/effect/dist/esm/Effect.js'))
		return walk((file, code) => runSync(resolveImports(file, code, {}, [], true)))
	}
	const { graph, graphJs } = require(implementation)
	return (graph ? graph(roots, { changed: [changed] }) : graphJs(roots, [changed], [], [])).affected
}

process.stdout.write(`${(await run()).sort().join('\n')}\n`)
