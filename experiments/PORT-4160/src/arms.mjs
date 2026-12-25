// The designs under comparison. Each takes a project and returns the config a build would
// use, or undefined when the build stops, plus every problem it shows the user.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { diagnose } from './evidence.mjs'
import { unresolved, walk } from './graph.mjs'
import { defaultConfig, productionLoad } from './runtime.mjs'
import { readTolerant } from './tolerant.mjs'

/** Today: the production loader, with the same fallback every bundler plugin applies. */
export const today = (dir, entries, store) => {
	const { config, error, printed } = productionLoad(dir)
	if (error && error._tag !== 'FailedToReadConfigError') {
		return { config: undefined, messages: [error.message, ...printed], graph: undefined }
	}
	const used = config ?? defaultConfig
	return { config: used, messages: [], graph: walk(entries, used, store) }
}

/** Directory-name convention: `lib/<name>` is imported as `<name>/` from its src, contracts or root. */
const conventional = (root) => {
	const found = []
	const visit = (dir) => {
		let names = []
		try {
			names = fs
				.readdirSync(path.join(dir, 'lib'), { withFileTypes: true })
				.filter((e) => e.isDirectory())
				.map((e) => e.name)
		} catch {}
		for (const name of names.sort()) {
			const at = path.join(dir, 'lib', name)
			const inner = ['src', 'contracts'].find((d) => fs.existsSync(path.join(at, d)))
			found.push([`${name}/`, `${inner ? path.join(at, inner) : at}/`])
			visit(at)
		}
	}
	visit(root)
	return Object.fromEntries(found.reverse())
}

/** Best improvement on the current stack: same parser, positions kept, all errors, convention for gaps. */
export const improved = (dir, entries, store, gaps = conventional) => {
	const root = path.resolve(dir)
	const { config: declared, diagnostics } = readTolerant(root)
	const config = { ...declared, remappings: { ...gaps(root), ...declared.remappings } }
	const graph = walk(entries, config, store)
	for (const u of unresolved(graph, store)) diagnostics.push({ ...u, message: `could not resolve "${u.spec}"` })
	return { config, diagnostics, graph }
}

export const evidence = (dir, entries, store) => diagnose(dir, entries, store)

/** The strongest current-stack option: the improved loader, with gaps filled by an installed forge. */
export const improvedWithForge = (forge) => (dir, entries, store) =>
	improved(dir, entries, store, (root) => {
		try {
			const out = execFileSync(forge, ['config', '--json'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
			const pairs = JSON.parse(out).remappings.map((r) => [r.slice(0, r.indexOf('=')), r.slice(r.indexOf('=') + 1)])
			return Object.fromEntries(
				pairs.map(([prefix, target]) => [prefix, path.resolve(root, target) + (target.endsWith('/') ? '/' : '')]),
			)
		} catch {
			return conventional(root)
		}
	})

/** The evidence design, for a user who also accepts every one-line suggestion to use another library's copy. */
export const evidenceAccepted = (dir, entries, store) => diagnose(dir, entries, store, { acceptPrivate: true })
