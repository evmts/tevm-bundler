import { createHash } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { Effect } from 'effect'
import { resolveImportPath } from '../../../packages/resolutions/src/utils/resolveImportPath.js'
import { scanSolidityImports } from '../../../packages/resolutions/src/utils/scanSolidityImports.js'
import { applyRemappings, formatRemapping, unmappedName } from './solcImports.js'

/** Every problem in the graph, not only the first one. */
export class SealError extends Error {
	name = 'SealError'
	/** @param {ReadonlyArray<{ file: string, line: number, column: number, message: string }>} problems */
	constructor(problems) {
		super(problems.map((p) => `${p.file}:${p.line}:${p.column} ${p.message}`).join('\n'))
		this.problems = problems
	}
}

const slash = (/** @type {string} */ path) => path.replaceAll('\\', '/')

/** @param {string} code @param {number} offset */
const position = (code, offset) => {
	const before = code.slice(0, offset).split(/\r\n|\r|\n/)
	return { line: before.length, column: (before.at(-1) ?? '').length + 1 }
}

/** @param {string} root @param {string} path @returns {string | undefined} */
const insideRoot = (root, path) => {
	const name = slash(relative(root, path))
	return name === '' || name === '..' || name.startsWith('../') || /^(?:[A-Za-z]:|\/)/.test(name) ? undefined : name
}

/** Names a file outside the root by the npm package that owns it, which is the same on every machine. */
const packageName = (/** @type {string} */ path, /** @type {typeof nodeFs} */ fs) => {
	for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
		if (!fs.existsSync(`${dir}/package.json`)) continue
		const { name } = JSON.parse(fs.readFileSync(`${dir}/package.json`, 'utf8'))
		if (typeof name === 'string' && name !== '') return `${name}/${slash(relative(dir, path))}`
	}
	return undefined
}

/**
 * Resolves the same import graph as `moduleFactory`, but never edits a source file. Each file gets a
 * machine-independent source unit name, and the resolution decisions are handed to solc as remappings.
 * The project's own remappings are passed through as written. An exact, file-scoped remapping is added only for
 * an edge that solc would otherwise resolve differently from `@tevm/resolutions`.
 *
 * @param {{ entry: string, root: string, remappings?: Record<string, string>, libs?: ReadonlyArray<string>, fs?: typeof nodeFs }} options
 */
export const sealGraph = ({ entry, root, remappings = {}, libs = [], fs = nodeFs }) => {
	const realRoot = fs.realpathSync(root)
	/** @typedef {{ real: string, logical: Set<string>, raw: string, edges: Array<{ path: string, start: number, to: string }> }} Unit */
	/** @type {Map<string, Unit>} */
	const units = new Map()
	/** @type {Array<{ file: string, line: number, column: number, message: string }>} */
	const problems = []

	/** One entry per real file, so a file reached through two symlinks is compiled once. */
	const visit = (/** @type {string} */ logical) => {
		const real = fs.realpathSync(logical)
		let unit = units.get(real)
		if (!unit) {
			unit = { real, logical: new Set(), raw: fs.readFileSync(real, 'utf8'), edges: [] }
			units.set(real, unit)
			queue.push({ unit, from: logical })
		}
		unit.logical.add(logical)
		return real
	}

	/** Tries the path as written, then the real location, where pnpm keeps a package's own dependencies. */
	const target = (/** @type {string} */ from, /** @type {string} */ real, /** @type {string} */ path) => {
		let error
		for (const importer of from === real ? [real] : [from, real]) {
			const result = Effect.runSync(Effect.either(resolveImportPath(importer, path, remappings, libs, true)))
			if (result._tag === 'Left') {
				error ??= String(/** @type {any} */ (result.left.cause)?.message ?? result.left.message)
				continue
			}
			if (fs.existsSync(result.right)) return { path: result.right }
			error ??= `"${path}" resolves to ${result.right}, which does not exist`
		}
		return { error }
	}

	/** @type {Array<{ unit: Unit, from: string }>} */
	const queue = []
	const entryReal = visit(resolve(entry))
	for (let next = queue.shift(); next; next = queue.shift()) {
		const { unit, from } = next
		for (const { path, start } of scanSolidityImports(unit.raw)) {
			const found = target(from, unit.real, path)
			if (found.path) unit.edges.push({ path, start, to: visit(found.path) })
			else problems.push({ file: from, ...position(unit.raw, start), message: found.error ?? 'unresolved' })
		}
	}
	if (problems.length > 0) throw new SealError(problems)

	/** @type {Map<string, string>} */
	const names = new Map()
	/** @type {Map<string, string>} */
	const files = new Map()
	for (const { real, logical } of units.values()) {
		const inside = [...logical].flatMap((path) => insideRoot(root, path) ?? [])
		const fallback = insideRoot(realRoot, real) ?? packageName(real, fs) ?? slash(relative(realRoot, real))
		const preferred = inside.sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0] ?? fallback
		const name = files.has(preferred) ? slash(relative(realRoot, real)) : preferred
		if (files.has(name)) throw new Error(`Two files would share the source unit name ${name}`)
		names.set(real, name)
		files.set(name, real)
	}
	const nameOf = (/** @type {string} */ real) => /** @type {string} */ (names.get(real))

	const settings = Object.entries(remappings).flatMap(([prefix, value]) => {
		const inside = insideRoot(root, resolve(value))
		// A target outside the root would put a machine path in the metadata. Its edges are sealed one by one below.
		if (inside === undefined) return []
		return [{ context: '', prefix, target: /[\\/]$/.test(value) ? `${inside}/` : inside }]
	})
	/** @param {(unit: Unit, edge: Unit['edges'][number], wanted: string, unmapped: string, actual: string) => void} onMismatch */
	const eachMismatch = (onMismatch) => {
		for (const unit of units.values()) {
			for (const edge of unit.edges) {
				const wanted = nameOf(edge.to)
				const unmapped = unmappedName(edge.path, nameOf(unit.real))
				const actual = applyRemappings(unmapped, nameOf(unit.real), settings)
				if (actual !== wanted) onMismatch(unit, edge, wanted, unmapped, actual)
			}
		}
	}
	let sealedEdges = 0
	eachMismatch((unit, _edge, wanted, prefix) => {
		const context = nameOf(unit.real)
		if (/[:=]/.test(context) || prefix.includes('=')) {
			throw new Error(`Cannot express the import ${prefix} in ${context} as a solc remapping`)
		}
		settings.push({ context, prefix, target: wanted })
		sealedEdges++
	})
	eachMismatch((unit, edge, wanted, _unmapped, actual) => {
		throw new Error(`${nameOf(unit.real)} imports ${edge.path}: solc would load ${actual} instead of ${wanted}`)
	})

	const sorted = [...units.values()].sort((a, b) => (nameOf(a.real) < nameOf(b.real) ? -1 : 1))
	return {
		entry: nameOf(entryReal),
		sources: Object.fromEntries(sorted.map((unit) => [nameOf(unit.real), { content: unit.raw }])),
		remappings: settings.map(formatRemapping).sort(),
		/** Source unit name to absolute path. Kept beside the compiler input and never sent to solc. */
		files: Object.fromEntries(sorted.map((unit) => [nameOf(unit.real), unit.real])),
		imports: Object.fromEntries(
			sorted.map((unit) => [nameOf(unit.real), unit.edges.map(({ path, to }) => ({ path, to: nameOf(to) }))]),
		),
		sealedEdges,
	}
}

/** Content address of a compilation. Equal on two machines exactly when compiler and input are equal. */
export const inputDigest = (/** @type {unknown} */ input, /** @type {string} */ compilerVersion) =>
	createHash('sha256')
		.update(`${compilerVersion}\n${JSON.stringify(input)}`)
		.digest('hex')
