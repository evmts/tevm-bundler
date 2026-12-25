/** @param {string | null | undefined} value */
export const escapeComment = (value) =>
	String(value ?? '')
		.replace(/\*\//g, '*\\/')
		.replace(/\r?\n/g, '\n * ')

/** @param {import('./humanReadable.js').AbiParam} param @returns {string} */
const canonicalType = (param) =>
	param.components !== undefined && param.type.startsWith('tuple')
		? `(${param.components.map(canonicalType).join(',')})${param.type.slice(5)}`
		: param.type

/**
 * Looks up solc `userdoc` notices by canonical function signature.
 * @param {{ methods?: Record<string, { notice?: string }> } | undefined} userdoc
 */
export const documentation = (userdoc) => {
	const notices = new Map(Object.entries(userdoc?.methods ?? {}))
	return {
		/** @param {import('./humanReadable.js').AbiItem} item @returns {string[]} */
		forItem: (item) => {
			const notice = notices.get(`${item.name}(${(item.inputs ?? []).map(canonicalType).join(',')})`)?.notice
			return notice
				? [
						String(notice)
							.replace(/\*\//g, '*\\/')
							.replace(/\s*\r?\n\s*/g, ' '),
					]
				: []
		},
	}
}
