// Follows imports with the production scanner and resolver, but keeps going after a failure.
import fs from 'node:fs'
import path from 'node:path'
import { resolveImportPath, runSync, scanSolidityImports } from './runtime.mjs'
import { position } from './tolerant.mjs'

export class SourceStore {
	#files = new Map()
	/** Source text and scanned imports, or undefined when the file cannot be read. */
	get(file) {
		if (this.#files.has(file)) return this.#files.get(file)
		let entry
		try {
			const text = fs.readFileSync(file, 'utf8')
			entry = { text, imports: scanSolidityImports(text) }
		} catch {}
		this.#files.set(file, entry)
		return entry
	}
}

/** Longest matching prefix, the same precedence as production. */
export const matchRemapping = (spec, remappings) =>
	Object.keys(remappings)
		.filter((key) => spec.startsWith(key))
		.sort((a, b) => b.length - a.length)[0]

/** @returns {Map<string, {spec: string, to?: string, offset: number}[]>} imports of every reachable file */
export const walk = (entries, config, store) => {
	const graph = new Map()
	const stack = [...entries]
	while (stack.length) {
		const file = stack.pop()
		if (graph.has(file)) continue
		const source = store.get(file)
		const edges = []
		graph.set(file, edges)
		for (const { path: spec, start } of source?.imports ?? []) {
			let to
			try {
				const resolved = runSync(resolveImportPath(file, spec, config.remappings, config.libs, true))
				if (store.get(resolved)) to = resolved
			} catch {}
			edges.push({ spec, to, offset: start })
			if (to) stack.push(to)
		}
	}
	return graph
}

export const unresolved = (graph, store) => {
	const found = []
	for (const [file, edges] of graph) {
		for (const { spec, to, offset } of edges) {
			if (!to) found.push({ file, spec, ...position(store.get(file).text, offset) })
		}
	}
	return found
}

export const listSolidity = (dir) => {
	const files = []
	const visit = (at) => {
		for (const e of fs.readdirSync(at, { withFileTypes: true })) {
			const child = path.join(at, e.name)
			if (e.isDirectory()) visit(child)
			else if (e.name.endsWith('.sol')) files.push(child)
		}
	}
	visit(dir)
	return files.sort()
}
