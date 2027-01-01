/**
 * node fuzz.mjs dense <cases> [seed]
 * node fuzz.mjs real <cases> <seed> <empty directory> <@openzeppelin/contracts directory>
 * Exits 1 on any stale verdict.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createImpactGraph } from './engine.mjs'
import { denseProject, random, truth } from './oracle.mjs'
import { createProject } from './project.mjs'

/** @typedef {{ cases: number, compiled: number, unchanged: number, skipped: number, rebuilt: number, unknown: number, stale: string[], errors: Map<string, number> }} Tally */
/** @returns {Tally} */
const newTally = () => ({
	cases: 0,
	compiled: 0,
	unchanged: 0,
	skipped: 0,
	rebuilt: 0,
	unknown: 0,
	stale: [],
	errors: new Map(),
})

/** @param {Tally} tally @param {string | undefined} verdict @param {boolean} differs @param {() => string} describe */
const score = (tally, verdict, differs, describe) => {
	tally.compiled++
	if (!differs) tally.unchanged++
	if (verdict === undefined || verdict === 'same') {
		if (differs) tally.stale.push(describe())
		else tally.skipped++
	} else if (verdict === 'unknown') tally.unknown++
	else tally.rebuilt++
}

/**
 * @param {number} cases @param {number} seed @param {typeof createImpactGraph} [create]
 */
export const fuzzDense = (cases, seed, create = createImpactGraph) => {
	const tally = newTally()
	const next = random(seed)
	const batch = 25
	for (let done = 0; done < cases; done += batch) {
		/** @type {Record<string, string>} */
		const before = {}
		/** @type {Record<string, string>} */
		const after = {}
		/** @type {string[]} */
		const entries = []
		const verdicts = new Map()
		for (let i = 0; i < batch; i++) {
			const project = denseProject(next)
			let sources = Object.fromEntries(Object.entries(project.render()).map(([f, c]) => [`/p${i}/${f}`, c]))
			const graph = create({ files: { read: (/** @type {string} */ file) => sources[file] } })
			const tracked = [`/p${i}/entry.sol`, `/p${i}/base.sol`]
			for (const entry of tracked) graph.track(entry)
			Object.assign(before, sources)
			const edits = next() < 0.6 ? 1 : 1 + Math.floor(next() * 3)
			for (let e = 0; e < edits; e++) project.mutate()
			sources = Object.fromEntries(Object.entries(project.render()).map(([f, c]) => [`/p${i}/${f}`, c]))
			Object.assign(after, sources)
			const result = graph.update(Object.keys(sources))
			for (const entry of tracked) {
				entries.push(entry)
				verdicts.set(entry, result.get(entry)?.verdict)
			}
		}
		tally.cases += batch
		const a = truth(before, entries)
		const b = truth(after, entries)
		for (const message of [...a.errors, ...b.errors]) {
			const key = message.split('\n')[0]
			tally.errors.set(key, (tally.errors.get(key) ?? 0) + 1)
		}
		if (a.errors.length || b.errors.length) continue
		for (const entry of entries) {
			score(tally, verdicts.get(entry), a.output.get(entry) !== b.output.get(entry), () => {
				const dir = path.posix.dirname(entry)
				const dump = (/** @type {Record<string, string>} */ all) =>
					Object.entries(all)
						.filter(([f]) => f.startsWith(`${dir}/`))
						.map(([, c]) => c)
						.join('\n')
				return `${entry}\n--- before\n${dump(before)}\n--- after\n${dump(after)}`
			})
		}
	}
	return tally
}

/** Random token edits in real library code, checked against solc for every entry. */
const fuzzReal = (
	/** @type {number} */ cases,
	/** @type {number} */ seed,
	/** @type {string} */ dir,
	/** @type {string} */ openzeppelin,
) => {
	const tally = newTally()
	const next = random(seed)
	const project = createProject(path.resolve(dir), openzeppelin, 6)
	/** @type {Map<string, string>} */
	const sources = new Map()
	const graph = createImpactGraph({
		files: {
			read(file) {
				if (!sources.has(file) && fs.existsSync(file) && fs.statSync(file).isFile())
					sources.set(file, fs.readFileSync(file, 'utf8'))
				return sources.get(file)
			},
		},
	})
	for (const entry of project.entries) graph.track(entry)
	const files = [...new Set(project.entries.flatMap((entry) => graph.closure(entry).files))]
	const linked = () => Object.fromEntries(files.map((file) => [file, graph.linked(file)]))
	let previous = truth(linked(), project.entries)
	if (previous.errors.length) throw new Error(previous.errors[0])
	const pick = (/** @type {any[]} */ items) => items[Math.floor(next() * items.length)]
	while (tally.cases < cases) {
		tally.cases++
		const file = pick(files)
		const original = /** @type {string} */ (sources.get(file))
		const words = [...original.matchAll(/\b[A-Za-z_]\w*\b|\b\d+\b/g)]
		const statements = [...original.matchAll(/(?<=[;{}]\s*)[^;{}/*]+;/g)]
		const kind = next()
		let edited = original
		const replace = (/** @type {RegExpMatchArray} */ m, /** @type {string} */ text) =>
			original.slice(0, m.index) + text + original.slice(/** @type {number} */ (m.index) + m[0].length)
		if (kind < 0.3) edited = replace(pick(words), pick(words)[0])
		else if (kind < 0.5 && statements.length) edited = replace(pick(statements), '')
		else if (kind < 0.7 && statements.length) edited = replace(pick(statements), pick(statements)[0])
		else if (kind < 0.85 && statements.length) {
			const m = pick(statements)
			edited = replace(m, `${m[0]} ${pick(statements)[0]}`)
		} else {
			const revert = pick([...original.matchAll(/revert [^;{}]+;/g)])
			if (revert) edited = replace(revert, pick([...original.matchAll(/revert [^;{}]+;/g)])[0])
		}
		if (edited === original) continue
		sources.set(file, edited)
		const verdicts = graph.update([file])
		const complete = [...verdicts.values()].every(({ verdict }) => verdict !== 'unknown')
		const current = complete ? truth(linked(), project.entries) : { errors: ['unknown'], output: new Map() }
		if (current.errors.length) {
			tally.errors.set('does not compile', (tally.errors.get('does not compile') ?? 0) + 1)
			sources.set(file, original)
			graph.update([file])
			continue
		}
		for (const entry of project.entries) {
			score(
				tally,
				verdicts.get(entry)?.verdict,
				previous.output.get(entry) !== current.output.get(entry),
				() => `${entry} after an edit of ${file}`,
			)
		}
		previous = current // Accepted edits accumulate, so the project drifts away from the original.
	}
	return tally
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
	const [mode, cases = '500', seed = '1', dir = '', openzeppelin = ''] = process.argv.slice(2)
	const tally =
		mode === 'real' ? fuzzReal(Number(cases), Number(seed), dir, openzeppelin) : fuzzDense(Number(cases), Number(seed))
	const { stale, errors, ...counts } = tally
	console.log(
		JSON.stringify({
			mode,
			seed: Number(seed),
			...counts,
			stale: stale.length,
			errors: Object.fromEntries([...errors].slice(0, 8)),
		}),
	)
	if (stale.length) {
		console.log(stale[0])
		process.exit(1)
	}
}
