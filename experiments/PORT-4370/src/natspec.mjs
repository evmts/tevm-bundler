/**
 * NatSpec tags, following solc's DocStringParser, and its inheritance rules.
 * Only `notice` text reaches the generated module, so other tags matter only for whether they exist.
 */

/** @typedef {import('./parser.mjs').Node} Node */

/** @param {string} text @param {number} from @param {string} char */
const indexOrEnd = (text, from, char) => {
	const at = text.indexOf(char, from)
	return at === -1 ? text.length : at
}

/**
 * @param {string | undefined} text
 * @returns {Map<string, string[]>} contents by tag name
 */
export const parseTags = (text) => {
	/** @type {Map<string, string[]>} */
	const tags = new Map()
	if (!text) return tags
	/** @type {string[] | undefined} */
	let last
	/** @param {string} name */
	const open = (name) => {
		last = tags.get(name) ?? []
		last.push('')
		tags.set(name, last)
	}
	/** @param {string} content */
	const append = (content) => {
		if (last) last[last.length - 1] += content
	}
	let at = 0
	while (at < text.length) {
		const newline = indexOrEnd(text, at, '\n')
		const tag = indexOrEnd(text, at, '@')
		if (tag < newline) {
			const match = /** @type {RegExpExecArray} */ (/^[^ \t\n]*/.exec(text.slice(tag + 1, newline)))
			const nameEnd = tag + 1 + match[0].length
			open(match[0])
			at = Math.min(nameEnd + 1, text.length)
			// A tag that ends its line continues on the next one.
			const end = indexOrEnd(text, at, '\n')
			append(text.slice(at, end).replace(/^[ \t]+/, ''))
			at = end + 1
		} else if (last) {
			const first = text[at]
			if (first !== ' ' && first !== '\t') append(' ')
			append(text.slice(at, newline))
			at = newline + 1
		} else {
			open('notice')
			append(text.slice(at, newline).replace(/^[ \t]+/, ''))
			at = newline + 1
		}
	}
	return tags
}

/** @param {Map<string, string[]>} tags */
export const noticeOf = (tags) => (tags.get('notice') ?? []).join('')

/**
 * Adds the tags that solc copies from the function being overridden.
 * @param {Map<string, string[]>} tags @param {Map<string, string[]>} base
 */
export const inheritTags = (tags, base) => {
	const merged = new Map(tags)
	for (const [name, contents] of base) {
		if (name !== 'inheritdoc' && !name.startsWith('custom') && !tags.has(name)) merged.set(name, contents)
	}
	return merged
}
