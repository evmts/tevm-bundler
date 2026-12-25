/**
 * Loads copies of the front end with one deliberate defect, to prove that the differential
 * tests notice defects. The source on disk is not touched.
 */
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

/** @type {Record<string, { file: string, from: string, to: string }>} */
export const MUTANTS = {
	'reachable errors ignored': {
		file: 'usage.mjs',
		from: 'const inner = { vars: new Map(), parent: env }\n				for (const child of node.body)',
		to: 'const inner = { vars: new Map(), parent: env }\n				for (const child of [])',
	},
	'overloads left in source order': {
		file: 'interface.mjs',
		from: 'if (group.length > 1) group.sort',
		to: 'if (group.length > 9) group.sort',
	},
	'library types in error signatures': {
		file: 'interface.mjs',
		from: 'signatureType(type, false))\n			.join',
		to: "signatureType(type, decl.owner?.kind === 'library'))\n			.join",
	},
	'documentation never inherited': {
		file: 'interface.mjs',
		from: 'if (base && bases.length === 1',
		to: 'if (base && bases.length === 9',
	},
	'documentation inherited from the first of two bases': {
		file: 'interface.mjs',
		from: 'if (base && bases.length === 1',
		to: 'if (base && bases.length >= 1',
	},
	'super calls the same contract': { file: 'usage.mjs', from: 'line.indexOf(from) + 1', to: 'line.indexOf(from)' },
}

registerHooks({
	resolve(specifier, context, nextResolve) {
		const resolved = nextResolve(specifier, context)
		const mutant = context.parentURL && new URL(context.parentURL).searchParams.get('mutant')
		if (!mutant || !resolved.url.includes('/src/')) return resolved
		const url = new URL(resolved.url)
		url.searchParams.set('mutant', mutant)
		return { ...resolved, url: url.href }
	},
	load(url, context, nextLoad) {
		const parsed = new URL(url)
		const mutant = parsed.searchParams.get('mutant')
		if (!mutant) return nextLoad(url, context)
		const { file, from, to } = /** @type {(typeof MUTANTS)[string]} */ (MUTANTS[mutant])
		let source = readFileSync(fileURLToPath(new URL(parsed.pathname, 'file:')), 'utf8')
		if (parsed.pathname.endsWith(`/src/${file}`)) {
			if (source.split(from).length !== 2) throw new Error(`mutant "${mutant}" no longer matches ${file}`)
			source = source.replace(from, () => to)
		}
		return { format: 'module', source, shortCircuit: true }
	},
})

/** @param {string} name @returns {Promise<typeof import('../src/index.mjs')>} */
export const loadMutant = (name) => import(`../src/index.mjs?mutant=${encodeURIComponent(name)}`)
