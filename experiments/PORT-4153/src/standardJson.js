import { posix } from 'node:path'
import { selectRemapping } from './linker.js'

/** The source unit name solc looks up before remappings: relative paths are joined, others are used as written. */
const unitName = (/** @type {string} */ importer, /** @type {string} */ spec) =>
	/^\.\.?\//.test(spec) ? posix.join(posix.dirname(importer), spec) : spec

/**
 * Turns a linked project into plain solc standard JSON. Sources are byte-identical to the files.
 * The import decisions become solc's own `context:prefix=target` remappings, so any solc reproduces the build.
 * @param {import('./linker.js').LinkedProject} project
 * @param {Record<string, unknown>} [settings]
 */
export const toStandardJson = ({ modules }, settings = {}) => {
	/** @type {import('./linker.js').Remapping[]} */
	const remappings = []
	for (const [importer, { imports }] of modules) {
		for (const { spec, target } of imports) {
			const prefix = unitName(importer, spec)
			if (prefix === target) continue
			if (/[:=]/.test(`${importer}${prefix}`)) {
				throw new Error(`solc remappings cannot express ${spec} imported by ${importer}`)
			}
			remappings.push({ context: importer, prefix, target, source: importer })
		}
	}
	// Prove that solc's selection rule gives back every decision before handing the project to solc.
	/** @type {Map<string, import('./linker.js').Remapping[]>} */
	const byContext = Map.groupBy(remappings, ({ context }) => context)
	for (const [importer, { imports }] of modules) {
		for (const { spec, target } of imports) {
			const name = unitName(importer, spec)
			const match = selectRemapping(byContext.get(importer) ?? [], importer, name)
			const actual = match ? `${match.target}${name.slice(match.prefix.length)}` : name
			if (actual !== target) throw new Error(`${spec} imported by ${importer} would reach ${actual}, not ${target}`)
		}
	}
	return {
		language: 'Solidity',
		sources: Object.fromEntries([...modules].map(([file, { text }]) => [file, { content: text }])),
		settings: {
			...settings,
			remappings: remappings.map(({ context, prefix, target }) => `${context}:${prefix}=${target}`),
		},
	}
}
