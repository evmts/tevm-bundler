// Runs every arm on identical project states and scores the contracts that become usable.
// Usage: node bench.mjs <corpus-dir> [--split dev|eval|holdout] [--corpus file.json] [--forge path] [--json out.json]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { evidence, evidenceAccepted, improved, improvedWithForge, today } from './src/arms.mjs'
import { listSolidity, SourceStore, unresolved, walk } from './src/graph.mjs'
import { defaultConfig } from './src/runtime.mjs'
import { tally } from './src/score.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const { values: opts, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		split: { type: 'string' },
		corpus: { type: 'string' },
		forge: { type: 'string' },
		json: { type: 'string' },
		verbose: { type: 'boolean' },
	},
})
const corpus = path.resolve(positionals[0])
const manifest = JSON.parse(fs.readFileSync(opts.corpus ?? path.join(here, 'corpus.json'), 'utf8'))
const forge = opts.forge && path.resolve(opts.forge)
const rows = []

const arms = {
	today: (dir, entries, store) => today(dir, entries, store),
	...(forge && { 'today+forge': (dir, entries, store) => today(dir, entries, store) }),
	improved,
	...(forge && { 'improved+forge': improvedWithForge(forge) }),
	evidence,
	'evidence+accept': evidenceAccepted,
}
const CONFIG = ['tevm.config.json', 'tevm.json', 'remappings.txt', 'foundry.toml', 'tsconfig.json', 'jsconfig.json']

/** Puts the project into one state, runs `body`, then puts every config file back. */
const withState = (dir, files, hidden, body) => {
	const saved = CONFIG.map((n) => [
		n,
		fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n)) : undefined,
	])
	const parked = hidden.map((rel, i) => [path.join(dir, rel), `${dir}.hidden-${i}`])
	for (const [from, to] of parked) fs.renameSync(from, to)
	const put = (name, content) => {
		const file = path.join(dir, name)
		if (content !== undefined) fs.writeFileSync(file, content)
		else if (fs.existsSync(file)) fs.unlinkSync(file)
	}
	for (const name of CONFIG) if (name in files) put(name, files[name])
	try {
		return body()
	} finally {
		for (const [name, content] of saved) put(name, content)
		for (const [from, to] of [...parked].reverse()) fs.renameSync(to, from)
	}
}

const asText = (remaps) =>
	Object.entries(remaps)
		.map(([k, v]) => `${k}=${v}\n`)
		.join('')
const asJson = (value) => JSON.stringify(value, null, 2)
const typo = (target) => {
	// Drop a letter from the package directory name.
	const parts = target.split('/')
	const at = parts.map((p) => p.length).lastIndexOf(Math.max(...parts.map((p) => p.length)))
	parts[at] = parts[at].slice(0, 3) + parts[at].slice(4)
	return parts.join('/')
}

for (const [name, project] of Object.entries(manifest.projects)) {
	if (opts.split && project.split !== opts.split) continue
	const dir = path.join(corpus, 'projects', name)
	process.chdir(dir)
	const entries = listSolidity(path.join(dir, project.entries)).filter(
		(f) => !/\/(?:test|tests|mocks?)\//.test(f.slice(dir.length)) && !project.exclude?.includes(path.relative(dir, f)),
	)
	const truthStore = new SourceStore()
	const truthConfig = {
		...defaultConfig,
		remappings: Object.fromEntries(Object.entries(project.truth).map(([k, v]) => [k, `${dir}/${v}`])),
	}
	const truthGraph = walk(entries, truthConfig, truthStore)
	const gaps = unresolved(truthGraph, truthStore)
	if (gaps.length)
		throw new Error(
			`${name}: truth is incomplete: ${gaps
				.slice(0, 5)
				.map((g) => `${g.spec} in ${g.file}`)
				.join('; ')}`,
		)
	const usedKeys = Object.keys(project.truth).filter((key) => {
		const others = Object.keys(project.truth).filter((k) => k.length > key.length)
		return [...truthGraph.values()]
			.flat()
			.some(({ spec }) => spec.startsWith(key) && !others.some((k) => spec.startsWith(k)))
	})
	const { truth } = project
	const minimal = Object.fromEntries(usedKeys.map((k) => [k, truth[k]]))
	const none = Object.fromEntries(CONFIG.map((n) => [n, undefined]))
	const states = [
		['healthy', 'control', { ...none, 'tevm.config.json': '{}', 'remappings.txt': asText(truth) }],
		['published', 'natural', { 'tevm.config.json': '{}', 'tsconfig.json': undefined }],
		['no-remappings', 'natural', { ...none, 'tevm.config.json': '{}' }],
		[
			'json-comma',
			'syntax',
			{ ...none, 'tevm.config.json': asJson({ debug: false, remappings: minimal }).replace('false,', 'false') },
		],
		[
			'json-truncated',
			'syntax',
			{ ...none, 'tevm.config.json': asJson({ remappings: minimal, debug: false }).slice(0, -20) },
		],
		['option-typo', 'schema', { ...none, 'tevm.config.json': asJson({ remapings: minimal, libs: 'lib' }) }],
		['bad-line', 'syntax', { ...none, 'tevm.config.json': '{}', 'remappings.txt': `${asText(minimal)}<<<<<<< HEAD\n` }],
	]
	for (const key of usedKeys) {
		const { [key]: target, ...rest } = minimal
		states.push([`drop ${key}`, 'dropped', { ...none, 'tevm.config.json': '{}', 'remappings.txt': asText(rest) }])
		states.push([
			`typo ${key}`,
			'mistyped',
			{ ...none, 'tevm.config.json': '{}', 'remappings.txt': asText({ ...minimal, [key]: typo(target) }) },
		])
		const moved = /(?:src|contracts)\/$/.test(target) ? target.replace(/(?:src|contracts)\/$/, '') : `${target}src/`
		states.push([
			`root ${key}`,
			'mistyped',
			{ ...none, 'tevm.config.json': '{}', 'remappings.txt': asText({ ...minimal, [key]: moved }) },
		])
		// Negative control: the library is not installed anywhere, so no answer is correct.
		if (/(?:lib|node_modules)\/[^/]/.test(target)) {
			const used = new Set(
				[...truthGraph.values()]
					.flat()
					.filter((e) => e.spec.startsWith(key))
					.map((e) => e.to),
			)
			const holder = /^(.*(?:lib|node_modules)\/(?:@[^/]+\/)?[^/]+)/.exec(target)[1]
			const repo = project.libs[holder] ?? project.libs[`${holder}/contracts`]
			const copies = Object.entries(project.libs)
				.filter(([at, r]) =>
					repo ? r.split(':')[0].replace(/\d+$/, '') === repo.split(':')[0].replace(/\d+$/, '') : at === holder,
				)
				.map(([at]) => at)
			const top = copies.filter((c) => !copies.some((o) => o !== c && c.startsWith(`${o}/`)))
			// Same, but copies of another version stay installed elsewhere and must not be picked silently.
			const holderAt = project.libs[holder] ? holder : `${holder}/contracts`
			if (used.size && copies.some((at) => project.libs[at] !== repo && !at.startsWith(`${holderAt}/`))) {
				states.push([
					`other-version ${key}`,
					'other-version',
					{ ...none, 'tevm.config.json': '{}', 'remappings.txt': asText(rest) },
					[holderAt],
				])
			}
			if (used.size && top.length)
				states.push([
					`absent ${key}`,
					'absent',
					{ ...none, 'tevm.config.json': '{}', 'remappings.txt': asText(rest) },
					top,
				])
		}
	}
	for (const [state, kind, files, hidden = []] of states) {
		withState(dir, files, hidden, () => {
			for (const [arm, run] of Object.entries(arms)) {
				const useForge = arm === 'today+forge'
				const original = path.join(dir, 'tevm.config.json')
				const before = fs.readFileSync(original, 'utf8')
				if (useForge) {
					// The user's only change is the documented foundryProject option.
					fs.writeFileSync(
						original,
						before.replace('{', `{"foundryProject":${JSON.stringify(forge)}${before.trim() === '{}' ? '' : ','}`),
					)
				}
				const store = new SourceStore()
				const stderr = console.error
				console.error = () => {}
				const start = performance.now()
				let result
				try {
					result = run(dir, entries, store)
				} finally {
					console.error = stderr
				}
				const ms = performance.now() - start
				fs.writeFileSync(original, before)
				const counts = tally(
					entries,
					result.graph,
					truthGraph,
					store.constructor === SourceStore ? mergeStores(store, truthStore) : store,
				)
				rows.push({
					project: name,
					split: project.split,
					state,
					kind,
					arm,
					...counts,
					ms: Math.round(ms),
					fixes: result.fixes?.map((f) => [f.prefix, path.relative(dir, f.target)]),
				})
			}
		})
	}
}

/** Hidden libraries exist only in the truth store, files under test only in the arm's store. */
function mergeStores(a, b) {
	return { get: (file) => b.get(file) ?? a.get(file) }
}

const sum = (list, field) => list.reduce((n, r) => n + r[field], 0)
const armNames = Object.keys(arms)
const table = (title, group) => {
	console.log(`\n${title}\n${'state'.padEnd(16)}${armNames.map((a) => a.padStart(20)).join('')}`)
	// FAULTS sums the repairable states. The library-missing controls can only be got wrong.
	for (const kind of [...new Set(group.map((r) => r.kind)), 'FAULTS', 'WRONG IN ANY']) {
		const cells = armNames.map((arm) => {
			if (kind === 'WRONG IN ANY')
				return String(
					sum(
						group.filter((r) => r.arm === arm),
						'wrong',
					),
				).padStart(20)
			const list = group.filter(
				(r) =>
					r.arm === arm &&
					(kind === 'FAULTS' ? !['control', 'absent', 'other-version'].includes(r.kind) : r.kind === kind),
			)
			return `${sum(list, 'green')}/${sum(list, 'green') + sum(list, 'red') + sum(list, 'wrong')} wrong ${sum(list, 'wrong')}`.padStart(
				20,
			)
		})
		console.log(kind.padEnd(16) + cells.join(''))
	}
}
for (const split of new Set(rows.map((r) => r.split)))
	table(
		`Usable contracts, ${split} projects (green/all, wrong = silently wrong source)`,
		rows.filter((r) => r.split === split),
	)
if (opts.verbose)
	for (const r of rows)
		if (
			r.arm === 'evidence' &&
			r.kind !== 'control' &&
			(r.wrong || (r.red && !['absent', 'other-version'].includes(r.kind)))
		)
			console.log(JSON.stringify(r))
if (opts.json) fs.writeFileSync(path.resolve(here, opts.json), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`)
