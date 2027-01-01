/**
 * node controls.mjs <cases> [seed]
 * Removes one safety rule of engine.mjs at a time. The fuzzer must find a stale verdict for each weakened engine;
 * otherwise a clean fuzz run would prove nothing about that rule.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fuzzDense } from './fuzz.mjs'
import { judge, tricky } from './oracle.mjs'

const source = fs.readFileSync(path.join(import.meta.dirname, 'engine.mjs'), 'utf8')
/** @type {Record<string, [string, string]>} */
export const weakened = {
	'bodies are ignored': ['const relevant = [...body.uses.keys()]', 'const relevant = /** @type {string[]} */ ([])'],
	'reused names are not ambiguous': ['(callables.get(name)?.length ?? 0) > 1', 'false'],
	'aliases are not ambiguous and do not leak': ['if (leaky.has(name) && !leaky.has(alias))', 'if (false)'],
	'locals never shadow': [
		'const shadowed = [...body.locals].some((id) => leaky.has(id) || containers.has(id))',
		'const shadowed = false',
	],
	'operators are ignored': ['operators ||= analysis.operators', 'operators = false'],
	'only direct leaks count': ['if ([...member.ids, ...uses].some((id) => leaky.has(id))) {', 'if (false) {'],
	'how a name is used is ignored': [
		".sort().join(' ')).join(' ')\n\t\t\t})",
		".slice(0, 0).join(' ') + id).join(' ')\n\t\t\t})",
	],
}

/** @param {[string, string]} change */
export const loadWeakened = async ([from, to]) => {
	if (source.split(from).length !== 2) throw new Error(`Expected one match for: ${from}`)
	const text = source.replace(from, () => to)
	return (await import(`data:text/javascript,${encodeURIComponent(text)}`)).createImpactGraph
}

if (process.argv[1] === import.meta.filename) {
	const [cases = '1000', seed = '1'] = process.argv.slice(2)
	let missed = 0
	for (const [name, change] of Object.entries(weakened)) {
		const create = await loadWeakened(change)
		const fooled = tricky.filter((pair) => {
			const { differs, verdict } = judge(create, pair)
			return differs && verdict === 'same'
		})
		const { compiled, stale } = fuzzDense(Number(cases), Number(seed), create)
		const caught = fooled.length + stale.length > 0
		if (!caught) missed++
		console.log(
			`${caught ? 'caught' : 'MISSED'}\tfuzz: ${stale.length} stale of ${compiled}\tpairs: ${fooled.length} of ${tricky.length}\t${name}`,
		)
	}
	process.exit(missed ? 1 : 0)
}
