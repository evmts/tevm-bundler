// The fundamentally different approach. Configuration is a hypothesis and the imports written in
// the project's Solidity are the evidence. For every import that does not resolve, find the
// directories under which *all* imports sharing its prefix exist, and accept one only if it is
// the right package by name, the choice is unique, and the importing file is entitled to that copy.
// Otherwise abstain and say why.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { matchRemapping, unresolved, walk } from './graph.mjs'
import { editDistance, nearest, readTolerant } from './tolerant.mjs'

const CONTAINERS = new Set(['lib', 'libs', 'node_modules', 'dependencies'])
const GENERIC = new Set(['contracts', 'contract', 'src', 'lib', 'packages', 'package', 'sol', 'solidity'])
/** Tokens that name a different package rather than decorate the same one. */
const isVariant = (t) =>
	/^v?\d+$/.test(t) || ['upgradeable', 'upgradable', 'legacy', 'fork', 'old', 'mocks', 'periphery', 'core'].includes(t)
const tokens = (name) =>
	name
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)

/** All .sol files below the project, by basename. Hidden and build output directories are skipped. */
export class FileIndex {
	#byName = new Map()
	#names = new Map()
	size = 0
	constructor(root) {
		this.root = root
		const visit = (dir) => {
			let entries
			try {
				entries = fs.readdirSync(dir, { withFileTypes: true })
			} catch {
				return
			}
			for (const e of entries) {
				if (e.isDirectory()) {
					if (e.name[0] !== '.' && !['out', 'cache', 'artifacts', 'broadcast'].includes(e.name))
						visit(`${dir}/${e.name}`)
				} else if (e.isFile() && e.name.endsWith('.sol')) {
					this.size++
					const list = this.#byName.get(e.name)
					if (list) list.push(dir)
					else this.#byName.set(e.name, [dir])
				}
			}
		}
		visit(root)
	}

	/** Directories `d` such that `d/rest` is an indexed file. */
	parentsOf(rest) {
		const at = rest.lastIndexOf('/')
		const dirs = this.#byName.get(rest.slice(at + 1)) ?? []
		if (at < 0) return dirs
		const tail = `/${rest.slice(0, at)}`
		return dirs.filter((d) => d.endsWith(tail)).map((d) => d.slice(0, -tail.length))
	}

	/** Names of the installed package that contains `dir`: its directory name and its manifest name. */
	packageNames(dir) {
		if (this.#names.has(dir)) return this.#names.get(dir)
		const segments = path.relative(this.root, dir).split('/')
		let end = 0
		for (let i = segments.length - 1; i >= 0 && end === 0; i--) {
			if (CONTAINERS.has(segments[i]) && i + 1 < segments.length) end = i + (segments[i + 1][0] === '@' ? 3 : 2)
		}
		const packageDir = path.join(this.root, ...segments.slice(0, end))
		const names =
			end > 0
				? [
						segments
							.slice(0, end)
							.join('/')
							.split(/(?:^|\/)(?:lib|libs|node_modules|dependencies)\//)
							.at(-1),
					]
				: []
		try {
			const { name } = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
			if (typeof name === 'string') names.push(name)
		} catch {}
		// A package in `x/lib/y` was installed by `x`, so its version was chosen for files under `x`.
		const owner = packageDir.replace(/\/(?:lib|libs|node_modules|dependencies)\/(?:@[^/]+\/)?[^/]+$/, '')
		const result = { names, packageDir, owner }
		this.#names.set(dir, result)
		return result
	}
}

/** The package an import names: `@scope/name` or the first path segment. */
const importedPackage = (spec) =>
	spec
		.split('/')
		.slice(0, spec[0] === '@' ? 2 : 1)
		.join('/')

const close = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= (a.length >= 8 ? 2 : 1))

/** Whether an installed package is the one named, with `fuzzy` for names that may be misspelled. */
export const samePackage = (wanted, installed, fuzzy = false) => {
	const equal = fuzzy ? close : (a, b) => a === b
	const have = tokens(installed)
	const [scope, name] = wanted[0] === '@' ? wanted.split('/') : ['', wanted]
	const own = tokens(name ?? '').filter((t) => !GENERIC.has(t))
	const scoped = tokens(scope).filter((t) => !GENERIC.has(t))
	// The scope counts too: `@acme/tokens` is not `zeta-tokens`. Manifest names supply it for `lib/tokens`.
	const must = [...own, ...scoped]
	if (must.length === 0) return false
	const scopeless = have.filter((t) => !GENERIC.has(t))
	return (
		must.every((t) => scopeless.some((h) => equal(t, h))) &&
		scopeless.every((h) => !isVariant(h) || [...own, ...scoped].includes(h))
	)
}

/** Hash of a file and everything it reaches through relative imports. */
const closureHash = (file, store) => {
	const seen = new Set()
	const hash = createHash('sha256')
	const visit = (at) => {
		if (seen.has(at)) return
		seen.add(at)
		const source = store.get(at)
		hash.update(source ? source.text : '\0missing')
		for (const { path: spec } of source?.imports ?? []) {
			hash.update(`\0${spec}`)
			if (spec.startsWith('.')) visit(path.resolve(path.dirname(at), spec))
		}
	}
	visit(file)
	return hash.digest('hex')
}

/** Splits a prefix after its next path segment. */
const deepen = (prefix, specs) => {
	const groups = new Map()
	for (const spec of specs) {
		const slash = spec.indexOf('/', prefix.length)
		if (slash < 0) continue
		const next = spec.slice(0, slash + 1)
		groups.set(next, [...(groups.get(next) ?? []), spec])
	}
	return groups
}

/**
 * The copies the importers would each see: the nearest one installed by a package around them.
 * Undefined when some importer has none, i.e. the only copies are private to other libraries.
 */
const visibleCopies = (dirs, importers, index) => {
	const chosen = new Set()
	for (const file of importers) {
		const seen = dirs
			.filter((d) => file.startsWith(`${index.packageNames(d).owner}/`))
			.sort((a, b) => index.packageNames(b).owner.length - index.packageNames(a).owner.length)
		if (seen.length === 0) return undefined
		chosen.add(seen[0])
	}
	return [...chosen]
}

const solve = (prefix, specs, context) => {
	const { index, store, declared, out, importers, acceptPrivate } = context
	let dirs
	for (const spec of specs) {
		const parents = index.parentsOf(spec.slice(prefix.length))
		dirs = dirs ? dirs.filter((d) => parents.includes(d)) : [...new Set(parents)]
		if (dirs.length === 0) break
	}
	const wanted = [...new Set(specs.map(importedPackage))]
	// Folders the prefix names below the package must be the same folders in the target:
	// `kit/contracts/utils/` may not become `kit/contracts/security`.
	const below = prefix
		.slice(0, -1)
		.split('/')
		.slice(prefix[0] === '@' ? 2 : 1)
		.join('/')
	const named = (dirs ?? []).filter((d) => {
		if (below && !`${d}/`.endsWith(`/${below}/`)) return false
		const { names } = index.packageNames(d)
		return (
			wanted.every((w) => names.some((n) => samePackage(w, n))) ||
			(declared?.names[0] && names.some((n) => samePackage(declared.names[0], n, true)))
		)
	})
	if (named.length === 0) {
		const groups = deepen(prefix, specs)
		if (groups.size === 0 || [...groups.keys()][0] === prefix) {
			out.refused.push({ prefix, specs, reason: dirs?.length ? 'unproven' : 'missing', candidates: dirs ?? [] })
			return
		}
		for (const [next, group] of groups) solve(next, group, context)
		return
	}
	// A misspelled target still says which package's copy was meant. Otherwise use what importers see.
	const meant = declared ? named.filter((d) => index.packageNames(d).owner === declared.owner) : []
	const seen = meant.length ? meant : visibleCopies(named, new Set(specs.flatMap((s) => importers.get(s))), index)
	const pool = seen ?? named
	pool.sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))
	// Two versions anywhere leave the project a choice to make, even if one copy is nearer.
	// A target the user wrote settles it.
	const contents = new Set(
		(meant.length ? meant : named).map((d) =>
			specs.map((s) => closureHash(`${d}/${s.slice(prefix.length)}`, store)).join(),
		),
	)
	if (contents.size > 1) {
		out.refused.push({ prefix, specs, reason: 'ambiguous', candidates: meant.length ? meant : named })
		return
	}
	if (!seen && !acceptPrivate) {
		out.refused.push({ prefix, specs, reason: 'private', candidates: pool })
		return
	}
	out.accepted.push({ prefix, target: `${pool[0]}/`, specs })
}

/** Root prefixes for unresolved imports: `@scope/` or `name/`. */
const rootPrefixes = (specs) => {
	const groups = new Map()
	for (const spec of specs) {
		const slash = spec.indexOf('/')
		if (slash < 1 || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(spec)) continue
		const prefix = spec.slice(0, slash + 1)
		groups.set(prefix, [...(groups.get(prefix) ?? []), spec])
	}
	return groups
}

/**
 * `acceptPrivate` also applies copies that belong to another library. It models a user who
 * accepts every such suggestion and is not safe by default: see the absent-library control.
 *
 * Reads whatever config exists, resolves the entries, and repairs what the evidence proves.
 * Nothing is written. `config` is usable at once and `fixes` is the edit to propose.
 */
export const diagnose = (dir, entries, store, { acceptPrivate = false } = {}) => {
	const root = path.resolve(dir)
	const { config: declaredConfig, diagnostics } = readTolerant(root)
	const config = { ...declaredConfig, remappings: { ...declaredConfig.remappings } }
	const fixes = new Map()
	let index
	let refused = []
	let graph = walk(entries, config, store)
	for (let round = 0; round < 32; round++) {
		const broken = unresolved(graph, store).filter(({ spec }) => !spec.startsWith('.'))
		if (broken.length === 0) {
			refused = []
			break
		}
		index ??= new FileIndex(root)
		const resolvedSpecs = new Map()
		for (const edges of graph.values())
			for (const { spec, to } of edges) if (to && !spec.startsWith('.')) resolvedSpecs.set(spec, to)
		const out = { accepted: [], refused: [] }
		const importers = new Map()
		for (const { spec, file } of broken) importers.set(spec, [...(importers.get(spec) ?? []), file])
		const context = { index, store, out, importers, acceptPrivate }
		const free = []
		const perKey = new Map()
		for (const spec of new Set(broken.map((b) => b.spec))) {
			const key = matchRemapping(spec, config.remappings)
			if (key === undefined) free.push(spec)
			else perKey.set(key, [...(perKey.get(key) ?? []), spec])
		}
		for (const [key, specs] of perKey) {
			// A remapping that works for other imports is right: the imported file is what is missing.
			if ([...resolvedSpecs.keys()].some((s) => matchRemapping(s, config.remappings) === key)) {
				const groups = new Map()
				for (const spec of specs) {
					const p = `${importedPackage(spec)}/`
					if (p.length > key.length) groups.set(p, [...(groups.get(p) ?? []), spec])
					else out.refused.push({ prefix: key, specs: [spec], reason: 'missing', candidates: [] })
				}
				for (const [p, group] of groups) solve(p, group, context)
				continue
			}
			const target = config.remappings[key]
			const declared = index.packageNames(path.resolve(root, target))
			// `name=dir` without separators glues the path on. Solve for the prefix that includes one.
			const prefix = key.endsWith('/') || !specs.every((s) => s[key.length] === '/') ? key : `${key}/`
			solve(prefix, specs, { ...context, declared })
		}
		for (const [prefix, specs] of rootPrefixes(free)) {
			// `lib/x/A.sol` and `src/B.sol` are paths from the project root, as solc and forge read them.
			const isOwn = (file) =>
				!path
					.relative(root, file)
					.split('/')
					.slice(0, -1)
					.some((s) => CONTAINERS.has(s))
			if (specs.every((s) => importers.get(s).every(isOwn)) && specs.every((s) => store.get(`${root}/${s}`))) {
				out.accepted.push({ prefix, target: `${root}/${prefix}`, specs })
			} else solve(prefix, specs, context)
		}
		let progress = false
		refused = out.refused
		for (const fix of out.accepted) {
			const next = { ...config.remappings, [fix.prefix]: fix.target }
			// Never let a repair change where an import that already works points.
			const hijacks = [...resolvedSpecs].some(
				([spec, to]) => matchRemapping(spec, next) === fix.prefix && fix.target + spec.slice(fix.prefix.length) !== to,
			)
			if (hijacks || config.remappings[fix.prefix] === fix.target) {
				refused.push({ ...fix, reason: 'conflict', candidates: [fix.target] })
				continue
			}
			config.remappings = next
			fixes.set(fix.prefix, { ...fix, replaces: declaredConfig.remappings[fix.prefix] })
			progress = true
		}
		if (!progress) break
		graph = walk(entries, config, store)
	}
	for (const problem of unresolved(graph, store)) {
		const why = refused.find((r) => r.specs.includes(problem.spec))
		diagnostics.push({ ...problem, message: explain(problem, why, root, index), refusal: why?.reason })
	}
	return { config, diagnostics, fixes: [...fixes.values()], graph, indexed: index?.size ?? 0 }
}

const explain = ({ file, spec }, why, root, index) => {
	const show = (d) => path.relative(root, d) || '.'
	if (spec.startsWith('.')) {
		const target = path.resolve(path.dirname(file), spec)
		let siblings = []
		try {
			siblings = fs.readdirSync(path.dirname(target)).filter((n) => n.endsWith('.sol'))
		} catch {}
		const meant = nearest(path.basename(target), siblings)
		return `"${spec}" does not exist${meant ? `, did you mean "${meant}"?` : ''}`
	}
	if (why?.reason === 'ambiguous') {
		return `"${spec}" matches ${why.candidates.length} installed copies with different contents (${why.candidates.map(show).join(', ')}). Map "${why.prefix}" to one of them`
	}
	if (why?.reason === 'private') {
		return `"${spec}" is only installed inside another library (${show(why.candidates[0])}), whose version may not suit this file. If it does, add ${why.prefix}=${show(why.candidates[0])}/`
	}
	if (why?.reason === 'unproven') {
		return `"${spec}": the package is not installed under that name. The same file path exists in ${why.candidates.slice(0, 3).map(show).join(', ')}, which was not used because its name does not match`
	}
	return `"${spec}" is not installed: none of the ${index?.size ?? 0} Solidity files in the project match it`
}
