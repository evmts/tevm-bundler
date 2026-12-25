/**
 * Generates typed JavaScript modules for plain `.sol` imports without running solc.
 *
 * A session keeps parsed files, so an edit re-reads one file. `generate` returns one of:
 *
 * - `exact`: if solc accepts the program, this module is byte-identical to the one the solc
 *   pipeline produces. `verify.mjs` checks both halves of that sentence in the background.
 * - `provisional`: only on request, for editors. Signatures are current, but a function body
 *   could not be read, or the file does not parse and the last good module is returned.
 * - `unsupported`: no promise is possible. The caller must run solc.
 */
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { emitModule } from './emit.mjs'
import { InterfaceBuilder } from './interface.mjs'
import { Unsupported } from './lexer.mjs'
import { parse } from './parser.mjs'
import { satisfiesPragma } from './pragma.mjs'
import { byteOrder, Program } from './program.mjs'
import { createResolver } from './resolve.mjs'

export { FORMATS } from './emit.mjs'

/** Compiler whose behaviour this front end reproduces: the `solc` release pinned by `@tevm/base-bundler`. */
export const SOLC_VERSION = '0.8.39'

/** @typedef {import('./emit.mjs').Artifact} Artifact */
/** @typedef {import('./parser.mjs').Unit} Unit */
/** @typedef {{ code: string, imports: { specifier: string, target: string }[] }} Source */
/**
 * @typedef {object} Result
 * @property {'exact' | 'provisional' | 'unsupported'} status
 * @property {string} [reason] why the module is not exact
 * @property {Artifact[]} [artifacts]
 * @property {string[]} files every source the module depends on
 */

/**
 * @param {object} [options]
 * @param {Record<string, string>} [options.remappings]
 * @param {string[]} [options.libs]
 * @param {'tevm/contract' | '@tevm/contract'} [options.contractPackage]
 * @param {(path: string) => string} [options.readFile] overrides disk reads, for unsaved editor buffers
 */
export const createSession = ({ remappings, libs, contractPackage = 'tevm/contract', readFile } = {}) => {
	const resolveImport = createResolver({ remappings, libs })
	/** @type {Map<string, { stamp: string, unit: Unit }>} */
	const parsed = new Map()
	/** @type {Map<string, { key: string, result: Result }>} */
	const results = new Map()
	const stats = { parsed: 0 }

	/** @param {string} file @returns {{ stamp: string, unit: Unit }} */
	const load = (file) => {
		const known = parsed.get(file)
		let stamp = ''
		let code
		if (readFile) {
			code = readFile(file)
			if (known && known.unit.tokens.code === code) return known
			stamp = String(stats.parsed)
		} else {
			const info = statSync(file, { throwIfNoEntry: false })
			if (!info) throw new Unsupported('file does not exist', file)
			stamp = `${info.mtimeMs}:${info.size}:${info.ino}`
			if (known?.stamp === stamp) return known
			code = readFileSync(file, 'utf8')
		}
		const entry = { stamp, unit: parse(code, file) }
		satisfiesPragma(entry.unit, SOLC_VERSION)
		stats.parsed++
		parsed.set(file, entry)
		return entry
	}

	/** @param {string} entry @param {string[]} files */
	const loadClosure = (entry, files) => {
		/** @type {Map<string, Unit>} */
		const units = new Map()
		/** @type {Map<string, string[]>} */
		const targets = new Map()
		const stamps = []
		const stack = [entry]
		while (stack.length > 0) {
			const file = /** @type {string} */ (stack.pop())
			if (units.has(file)) continue
			files.push(file)
			const { stamp, unit } = load(file)
			units.set(file, unit)
			stamps.push(`${file}\0${stamp}`)
			const imports = unit.imports.map((directive) => resolveImport(file, directive.path))
			targets.set(file, imports)
			stack.push(...imports)
		}
		return { units, targets, key: stamps.join('\n') }
	}

	/** @param {ReturnType<typeof loadClosure>} closure @param {string} entry @param {boolean} tolerant */
	const build = ({ units, targets }, entry, tolerant) => {
		const program = new Program(units, targets)
		if (tolerant) program.problems = []
		const builder = new InterfaceBuilder(program)
		const contracts = program.unit(entry).decls.filter((decl) => decl.t === 'Contract')
		if (contracts.length === 0) throw new Unsupported('file declares no contract', entry)
		const artifacts = contracts
			.sort((a, b) => byteOrder(a.name, b.name))
			.map((contract) => /** @type {Artifact} */ (builder.artifact(contract)))
		return { artifacts, problems: program.problems ?? [] }
	}
	/** @param {unknown} error */
	const explain = (error) =>
		// A defect in this front end must cost the user a slow compile, never a broken build.
		error instanceof Unsupported ? error.message : `internal error: ${error}`

	const session = {
		stats,
		/**
		 * Interface of every contract declared in a file.
		 * @param {string} path
		 * @param {{ provisional?: boolean }} [options]
		 * @returns {Result}
		 */
		analyze(path, { provisional = false } = {}) {
			const entry = resolve(path).replace(/\\/g, '/')
			/** @type {string[]} */
			const files = []
			/** @type {ReturnType<typeof loadClosure> | undefined} */
			let closure
			let reason
			try {
				if (entry.endsWith('.s.sol')) throw new Unsupported('script modules contain bytecode', entry)
				closure = loadClosure(entry, files)
				const known = results.get(entry)
				if (known?.key === closure.key) return known.result
				/** @type {Result} */
				const result = { status: 'exact', artifacts: build(closure, entry, false).artifacts, files }
				results.set(entry, { key: closure.key, result })
				return result
			} catch (error) {
				reason = explain(error)
			}
			if (provisional && !entry.endsWith('.s.sol')) {
				try {
					if (closure) return { status: 'provisional', reason, artifacts: build(closure, entry, true).artifacts, files }
				} catch {
					// Declarations are unreadable too. Fall through to the last good module.
				}
				const last = results.get(entry)
				if (last) return { status: 'provisional', reason, artifacts: last.result.artifacts, files }
			}
			return { status: 'unsupported', reason, files }
		},
		/**
		 * @param {string} path
		 * @param {import('./emit.mjs').Format} format
		 * @param {{ provisional?: boolean }} [options]
		 * @returns {Result & { code?: string }}
		 */
		generate(path, format, options) {
			const result = session.analyze(path, options)
			return result.artifacts ? { ...result, code: emitModule(result.artifacts, format, contractPackage) } : result
		},
		/**
		 * Sources that the last analysis of a file read, for `verify.mjs`.
		 * @param {string[]} files
		 * @returns {Record<string, Source>}
		 */
		sources(files) {
			return Object.fromEntries(
				files.map((file) => {
					const { unit } = load(file)
					const imports = unit.imports.map(({ path }) => ({ specifier: path, target: resolveImport(file, path) }))
					return [file, { code: unit.tokens.code, imports }]
				}),
			)
		},
	}
	return session
}
