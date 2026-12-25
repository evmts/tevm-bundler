/**
 * A model of how solc >= 0.8.8 turns an import path into a source unit name, written from the
 * "Import Path Resolution" chapter of the Solidity documentation. `sealGraph` uses it to know, before compiling,
 * which edges solc already resolves correctly. The test suite checks it against the names solc reports.
 */

/** @typedef {{ context: string, prefix: string, target: string }} Remapping */

/** @param {string} path */
const normalizeSegments = (path) => {
	/** @type {string[]} */
	const out = []
	for (const segment of path.split('/')) {
		if (segment === '' || segment === '.') continue
		if (segment === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
		else out.push(segment)
	}
	return out
}

/**
 * Source unit name of an import before remappings. Only `./` and `../` paths are relative to solc.
 * @param {string} importPath
 * @param {string} importer Source unit name of the importing file
 */
export const unmappedName = (importPath, importer) => {
	if (!importPath.startsWith('./') && !importPath.startsWith('../')) return importPath
	const segments = normalizeSegments(importPath)
	let base = importer.includes('/') ? importer.slice(0, importer.lastIndexOf('/')) : ''
	while (segments[0] === '..') {
		segments.shift()
		base = base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : ''
	}
	return base === '' ? segments.join('/') : `${base}/${segments.join('/')}`
}

/**
 * Longest matching context wins, then longest prefix, then the last entry.
 * @param {string} name
 * @param {string} importer
 * @param {ReadonlyArray<Remapping>} remappings
 */
export const applyRemappings = (name, importer, remappings) => {
	/** @type {Remapping | undefined} */
	let best
	for (const candidate of remappings) {
		if (!importer.startsWith(candidate.context) || !name.startsWith(candidate.prefix)) continue
		if (best && candidate.context.length < best.context.length) continue
		if (best && candidate.context.length === best.context.length && candidate.prefix.length < best.prefix.length)
			continue
		best = candidate
	}
	return best ? best.target + name.slice(best.prefix.length) : name
}

/** @param {Remapping} remapping */
export const formatRemapping = ({ context, prefix, target }) => `${context ? `${context}:` : ''}${prefix}=${target}`
