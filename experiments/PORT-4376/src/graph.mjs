/**
 * Loads a Solidity file and everything it imports.
 *
 * Path rules follow @tevm/resolutions: longest remapping prefix first, then relative imports, then
 * node_modules lookup, then `libs`; module ids are absolute paths with forward slashes. The path flavour
 * is a parameter so that the Windows rules can be exercised on any host.
 */
import nodePath from 'node:path'
import { Abstain } from './abstain.mjs'
import { parse } from './parse.mjs'

/** @param {string} p */
export const slash = (p) => p.replace(/\\/g, '/')

/**
 * @typedef {object} GraphOptions
 * @property {(path: string) => string} read
 * @property {(path: string) => boolean} isFile
 * @property {Record<string, string>} [remappings]
 * @property {readonly string[]} [libs]
 * @property {typeof nodePath.posix} [path] `path.win32` or `path.posix`; defaults to the host's
 * @property {readonly [number, number, number]} solcVersion version whose behaviour the output must match
 * @property {Map<string, { src: string, file: any }>} [cache] parsed files, reused while the text is unchanged
 */

/**
 * @param {string} entry absolute path
 * @param {GraphOptions} o
 */
export const loadGraph = (entry, o) => {
	const path = o.path ?? nodePath
	const remappings = Object.entries(o.remappings ?? {}).sort((a, b) => b[0].length - a[0].length)
	/** @type {Map<string, any>} */
	const files = new Map()

	/** @param {string} id */
	const load = (id) => {
		const src = o.read(id)
		const hit = o.cache?.get(id)
		if (hit !== undefined && hit.src === src) return hit.file
		const file = parse(id, src)
		checkPragmas(file, o.solcVersion)
		o.cache?.set(id, { src, file })
		return file
	}

	/** @param {string} from @param {string} spec */
	const target = (from, spec) => {
		for (const [prefix, value] of remappings) {
			if (!spec.startsWith(prefix)) continue
			const to = slash(path.resolve(slash(value + spec.slice(prefix.length))))
			// The original rejects a remapped import that climbs out of its target. Let it do so.
			if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(spec.slice(prefix.length))) throw new Abstain('import', `'..' in ${spec}`)
			return to
		}
		if (spec.startsWith('.')) return slash(path.resolve(path.dirname(from), spec))
		if (path.isAbsolute(spec) || !spec.endsWith('.sol')) throw new Abstain('import', spec)
		for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
			const candidate = path.join(dir, 'node_modules', spec)
			if (o.isFile(candidate)) return slash(candidate)
			if (path.dirname(dir) === dir) break
		}
		for (const lib of o.libs ?? []) {
			const candidate = path.join(lib, spec)
			if (o.isFile(candidate)) return slash(candidate)
		}
		throw new Abstain('import', `cannot find ${spec}`)
	}

	const root = slash(entry)
	const queue = [root]
	files.set(root, null)
	for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
		const file = load(id)
		files.set(id, file)
		for (const directive of file.imports) {
			const to = target(id, directive.path)
			directive.target = to
			if (!files.has(to)) {
				files.set(to, null)
				queue.push(to)
			}
		}
	}
	// solc numbers declarations in source-name order, which decides how same-named events and errors are listed.
	const names = [...files.keys()]
	if (names.some((name) => /[^\x20-\x7e]/.test(name)))
		names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
	else names.sort()
	names.forEach((name, i) => {
		files.get(name).order = i
	})
	return { files, entry: files.get(root) }
}

/** @param {string} v @returns {[number, number, number]} */
const triple = (v) => {
	const [a, b, c] = v.split('.').map(Number)
	return [a ?? 0, b ?? 0, c ?? 0]
}

/** @param {readonly number[]} a @param {readonly number[]} b */
const compare = (a, b) =>
	/** @type {number} */ (a[0]) - /** @type {number} */ (b[0]) ||
	/** @type {number} */ (a[1]) - /** @type {number} */ (b[1]) ||
	/** @type {number} */ (a[2]) - /** @type {number} */ (b[2])

/** @param {string} range @param {readonly number[]} version @returns {boolean | null} null when the range is not modelled */
export const satisfies = (range, version) => {
	const parts = range.match(/(\^|~|>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)/g)
	if (parts === null || range.replace(/(\^|~|>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)/g, '').trim() !== '') return null
	return parts.every((part) => {
		const [, op = '=', v = ''] = part.match(/^(\^|~|>=|<=|>|<|=)?\s*(.*)$/) ?? []
		const base = triple(v)
		const order = compare(version, base)
		if (op === '=') return order === 0
		if (op === '>=') return order >= 0
		if (op === '<=') return order <= 0
		if (op === '>') return order > 0
		if (op === '<') return order < 0
		if (order < 0) return false
		if (op === '~') return version[0] === base[0] && version[1] === base[1]
		return base[0] > 0
			? version[0] === base[0]
			: version[0] === 0 && version[1] === base[1] && (base[1] > 0 || version[2] === base[2])
	})
}

/** @param {any} file @param {readonly [number, number, number]} version */
const checkPragmas = (file, version) => {
	let solidity = 0
	for (const { name, value } of file.pragmas) {
		if (name === 'solidity') {
			solidity++
			// Anything else makes @tevm/resolutions fail with NoPragmaFoundError, so it must reach the original.
			if (
				!/^(?:\^|~|>|>=|<|<=)?\s*\d+\.\d+\.\d+$/.test(value) &&
				!/^>=?\d+\.\d+\.\d+\s*<\s*\d+\.\d+\.\d+$/.test(value)
			) {
				throw new Abstain('pragma', value)
			}
			if (satisfies(value, version) !== true)
				throw new Abstain('pragma', `${value} does not allow ${version.join('.')}`)
		} else if (name === 'abicoder' || name === 'experimental') {
			if (value !== 'v2' && value !== 'ABIEncoderV2') throw new Abstain('pragma', `${name} ${value}`)
		} else throw new Abstain('pragma', name)
	}
	if (solidity !== 1) throw new Abstain('pragma', `${solidity} solidity pragmas`)
}
