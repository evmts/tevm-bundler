/**
 * `userdoc`: the `@notice` text of a declaration, including the text it inherits.
 */
import { Abstain } from './abstain.mjs'

/** @typedef {import('./parse.mjs').Decl} Decl */

const isGap = (/** @type {string} */ c) => c === ' ' || c === '\t'

/**
 * @param {string | undefined} text
 * @returns {{ notice: string, inherit: string | null, any: boolean }}
 */
export const readTags = (text) => {
	/** @type {{ tag: string, value: string }[]} */
	const tags = []
	/** @type {{ tag: string, value: string } | null} */
	let last = null
	const doc = text ?? ''
	let i = 0
	const line = () => {
		const nl = doc.indexOf('\n', i)
		return nl === -1 ? doc.length : nl
	}
	while (i < doc.length) {
		const stop = line()
		const at = doc.indexOf('@', i)
		if (at !== -1 && at < stop) {
			let nameEnd = at + 1
			while (nameEnd < doc.length && !isGap(/** @type {string} */ (doc[nameEnd])) && doc[nameEnd] !== '\n') nameEnd++
			const tag = doc.slice(at + 1, nameEnd)
			// One separator is skipped even if it is a line break, so an empty tag takes the next line as its text.
			i = nameEnd + 1
			while (i < doc.length && isGap(/** @type {string} */ (doc[i]))) i++
			const end = line()
			last = { tag, value: doc.slice(i, end) }
			tags.push(last)
			i = end + 1
		} else if (last !== null) {
			const value = doc.slice(i, stop)
			last.value += value !== '' && !isGap(/** @type {string} */ (value[0])) ? ` ${value}` : value
			i = stop + 1
		} else if (i === 0) {
			while (i < stop && isGap(/** @type {string} */ (doc[i]))) i++
			last = { tag: 'notice', value: doc.slice(i, stop) }
			tags.push(last)
			i = stop + 1
		} else i = stop + 1
	}
	return {
		notice: tags
			.filter((t) => t.tag === 'notice')
			.map((t) => t.value)
			.join(''),
		inherit: tags.find((t) => t.tag === 'inheritdoc')?.value.trim() ?? null,
		any: tags.length > 0,
	}
}

export class Natspec {
	/** @param {import('./resolve.mjs').Resolver} resolver @param {(d: Decl) => string} signature external signature of a function or public variable */
	constructor(resolver, signature) {
		this.r = resolver
		this.signature = signature
		/** @type {Map<Decl, string>} */
		this.memo = new Map()
	}

	/** @param {Decl} d @returns {string} */
	notice(d) {
		const memo = this.memo.get(d)
		if (memo !== undefined) return memo
		const tags = readTags(d.doc)
		let text = tags.notice
		if (d.contract !== null && (d.k === 'var' || (d.k === 'function' && d.x.fkind !== 'constructor'))) {
			if (tags.inherit !== null) {
				const from = this.r.path({ file: d.file, contract: d.contract }, tags.inherit.split('.'))[0]
				const source = this.find(d, from)
				if (source === undefined) throw new Abstain('natspec', `@inheritdoc ${tags.inherit}`)
				if (text === '' && !/@notice/.test(d.doc ?? '')) text = this.notice(source)
			} else if (!tags.any) {
				const bases = this.overridden(d)
				if (bases.length === 1) {
					const base = /** @type {Decl} */ (bases[0])
					const same =
						d.k === 'var' ||
						(base.k === 'function' &&
							d.x.params.length === base.x.params.length &&
							d.x.params.every((/** @type {any} */ p, /** @type {number} */ i) => p.name === base.x.params[i].name))
					if (same) text = this.notice(base)
				}
			}
		}
		this.memo.set(d, text)
		return text
	}

	/** The nearest definition of `d` in each direct base. @param {Decl} d @returns {Decl[]} */
	overridden(d) {
		const wanted = this.signature(d)
		/** @type {Set<Decl>} */
		const out = new Set()
		const search = (/** @type {Decl} */ contract) => {
			for (const base of this.r.bases(contract)) {
				const hit = (base.x.members.get(d.name) ?? []).find(
					(/** @type {Decl} */ e) =>
						(e.k === 'function' || (e.k === 'var' && e.x.vis === 'public')) &&
						e.x.vis !== 'private' &&
						this.signature(e) === wanted,
				)
				if (hit === undefined) search(base)
				else out.add(hit)
			}
		}
		if (d.x.vis !== 'private') search(/** @type {Decl} */ (d.contract))
		return [...out]
	}

	/** @param {Decl} d @param {Decl | undefined} contract @returns {Decl | undefined} */
	find(d, contract) {
		for (const base of this.overridden(d)) {
			const hit = base.contract === contract ? base : this.find(base, contract)
			if (hit !== undefined) return hit
		}
		return undefined
	}
}
