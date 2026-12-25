import { createHash } from 'node:crypto'
import path from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { scanSolidityImports } from '../../../packages/resolutions/src/utils/scanSolidityImports.js'
import { Incremental, Pending } from './incremental.js'

/**
 * @typedef {{ context: string, prefix: string, target: string, source: string }} Remapping
 * @typedef {{ libs: string[], src: string[], name: string | undefined, remappings: Remapping[] }} PackageInfo
 * @typedef {{ path: string, rule: string, scope: string }} Resolution
 * @typedef {{ spec: string, target: string, rule: string, scope: string }} LinkedImport
 * @typedef {{ text: string, scope: string, imports: LinkedImport[] }} LinkedModule
 * @typedef {{ entries: string[], modules: Map<string, LinkedModule>, merged: Map<string, string> }} LinkedProject
 */

/** An import that has no single provable target. The linker never picks one silently. */
export class LinkError extends Error {
	/**
	 * @param {'UNRESOLVED' | 'AMBIGUOUS' | 'ESCAPES_PROJECT' | 'INVALID_CONFIG'} code
	 * @param {string} message
	 * @param {{ importer?: string, spec?: string, candidates?: string[] }} [details]
	 */
	constructor(code, message, details = {}) {
		super(message)
		this.name = 'LinkError'
		this.code = code
		this.importer = details.importer
		this.spec = details.spec
		this.candidates = details.candidates ?? []
	}
}

const { posix } = path
const join = (/** @type {string[]} */ ...segments) => {
	const joined = posix.join(...segments)
	return joined === '.' ? '' : joined
}
const parent = (/** @type {string} */ p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const isInside = (/** @type {string} */ p) => p !== '..' && !p.startsWith('../') && !posix.isAbsolute(p)
const isRelative = (/** @type {string} */ spec) => /^\.\.?\//.test(spec)
const strings = (/** @type {unknown} */ value) =>
	Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []

/**
 * Picks a remapping the way solc does: longest context, then longest prefix, then the last one declared.
 * @param {ReadonlyArray<Remapping>} remappings
 * @param {string} importer
 * @param {string} spec
 * @returns {Remapping | undefined}
 */
export const selectRemapping = (remappings, importer, spec) => {
	/** @type {Remapping | undefined} */
	let best
	for (const remapping of remappings) {
		if (!importer.startsWith(remapping.context) || !spec.startsWith(remapping.prefix)) continue
		if (best && remapping.context.length < best.context.length) continue
		if (best && remapping.context.length === best.context.length && remapping.prefix.length < best.prefix.length) {
			continue
		}
		best = remapping
	}
	return best
}

/**
 * Links a Solidity project by looking at what is in it.
 *
 * Each library is a scope. An import is answered by the scope that contains the importing file, then by the
 * enclosing scopes up to the project root, so two libraries can depend on different versions of a third.
 * A scope answers from its own declared remappings first, then from files that exist under its library
 * directories. No `forge`, no config file and no network are needed.
 */
export class Linker {
	/** @param {import('./hosts.js').Host & { root?: string }} host */
	constructor(host) {
		this.host = host
		this.memo = new Incremental()
		/** @type {Map<string, string>} */
		this.texts = new Map()
	}

	/** @param {string} p */
	kind(p) {
		return this.memo.get(`kind:${p}`, () => this.host.kind(p))
	}

	/** @param {string} p */
	list(p) {
		return this.memo.get(`list:${p}`, () => this.host.list(p))
	}

	/** @param {string} p */
	text(p) {
		return this.memo.get(`text:${p}`, () => {
			const text = this.texts.get(p)
			if (text === undefined) throw new Pending(p)
			return text
		})
	}

	/** @param {string} p */
	optionalText(p) {
		return this.kind(p) === 'file' ? this.text(p) : undefined
	}

	/**
	 * Tells the linker that a path was created, changed or deleted. A directory path covers everything below it.
	 * @param {string} p
	 */
	changed(p) {
		/** @type {string[]} */
		const stale = []
		for (const key of this.memo.entries.keys()) {
			const separator = key.indexOf(':')
			const type = key.slice(0, separator)
			if (type !== 'kind' && type !== 'list' && type !== 'text' && type !== 'real') continue
			const subject = key.slice(separator + 1)
			const below = subject === p || p === '' || subject.startsWith(`${p}/`)
			const above = type !== 'text' && (subject === '' || p.startsWith(`${subject}/`))
			if (below || above) stale.push(key)
		}
		for (const file of this.texts.keys()) {
			if (file === p || p === '' || file.startsWith(`${p}/`)) this.texts.delete(file)
		}
		this.memo.invalidate(stale)
	}

	/**
	 * @param {string} dir
	 * @returns {PackageInfo}
	 */
	packageInfo(dir) {
		return this.memo.get(`package:${dir}`, () => {
			/** @type {Array<[string, string, string]>} */
			const raw = []
			/** @type {string[]} */
			const libs = []
			/** @type {string[]} */
			const src = []
			const invalid = (/** @type {string} */ file, /** @type {string} */ why) =>
				new LinkError('INVALID_CONFIG', `${file} is invalid: ${why}`)
			const addEntry = (/** @type {string} */ entry, /** @type {string} */ file) => {
				const trimmed = entry.trim()
				if (trimmed === '') return
				const equals = trimmed.indexOf('=')
				if (equals < 1) throw invalid(file, `remapping ${JSON.stringify(entry)} is not [context:]prefix=target`)
				raw.push([trimmed.slice(0, equals).trim(), trimmed.slice(equals + 1).trim(), file])
			}

			if (dir === '') {
				const file = this.kind('tevm.config.json') === 'file' ? 'tevm.config.json' : 'tevm.json'
				const json = this.optionalText(file)
				if (json !== undefined) {
					/** @type {import('jsonc-parser').ParseError[]} */
					const errors = []
					const config = parseJsonc(json, errors, { allowTrailingComma: true })
					if (errors.length > 0 || typeof config !== 'object' || config === null)
						throw invalid(file, 'not a JSON object')
					libs.push(...strings(config.libs))
					for (const [prefix, target] of Object.entries(config.remappings ?? {})) {
						addEntry(`${prefix}=${target}`, file)
					}
				}
			}
			const tomlFile = join(dir, 'foundry.toml')
			const toml = this.optionalText(tomlFile)
			let foundryLibs = ['lib']
			if (toml !== undefined) {
				/** @type {any} */
				let config
				try {
					config = parseToml(toml)
				} catch (cause) {
					throw invalid(tomlFile, /** @type {Error} */ (cause).message)
				}
				const profile = config.profile?.default ?? {}
				if (profile.libs !== undefined) foundryLibs = strings(profile.libs)
				if (typeof profile.src === 'string') src.push(profile.src)
				for (const entry of strings(profile.remappings)) addEntry(entry, tomlFile)
			}
			const remappingsFile = join(dir, 'remappings.txt')
			for (const line of (this.optionalText(remappingsFile) ?? '').split(/\r\n|\r|\n/)) addEntry(line, remappingsFile)

			const manifest = this.optionalText(join(dir, 'package.json'))
			const name = manifest === undefined ? undefined : parseJsonc(manifest)?.name
			return {
				libs: [...new Set([...libs, ...foundryLibs, 'node_modules'])],
				src: [...new Set([...src, 'src', 'contracts'])],
				name: typeof name === 'string' ? name : undefined,
				remappings: raw.map(([key, target, source]) => {
					const colon = key.indexOf(':')
					const context = colon === -1 ? '' : key.slice(0, colon)
					const scope = dir === '' ? '' : `${dir}/`
					return { context: `${scope}${context}`, prefix: key.slice(colon + 1), target, source }
				}),
			}
		})
	}

	/**
	 * The scopes that may answer an import made from `dir`, nearest first and ending at the project root.
	 * @param {string} dir
	 * @returns {string[]}
	 */
	scopes(dir) {
		return this.memo.get(`scopes:${dir}`, () => {
			if (dir === '') return ['']
			const outer = this.scopes(parent(dir))
			const holder = posix.basename(parent(dir))
			const isScope =
				holder === 'lib' ||
				(holder === 'node_modules' && !posix.basename(dir).startsWith('@')) ||
				(holder.startsWith('@') && posix.basename(parent(parent(dir))) === 'node_modules') ||
				outer.some((scope) => this.packageInfo(scope).libs.some((lib) => join(scope, lib) === parent(dir))) ||
				this.kind(join(dir, 'node_modules')) === 'dir' ||
				['foundry.toml', 'remappings.txt', 'package.json'].some((file) => this.kind(join(dir, file)) === 'file')
			return isScope ? [dir, ...outer] : outer
		})
	}

	/**
	 * Canonical path of an existing file, so two links to one file are one source unit.
	 * @param {string} p
	 * @param {string} importer
	 * @param {string} spec
	 */
	real(p, importer, spec) {
		const real = this.memo.get(`real:${p}`, () => this.host.real(p))
		if (real === undefined) {
			throw new LinkError('ESCAPES_PROJECT', `${spec} imported by ${importer} is a link that leaves the project`, {
				importer,
				spec,
			})
		}
		return real
	}

	/**
	 * Files that exist and that `spec` can name from `scope`, without any declared remapping.
	 * @param {string} scope
	 * @param {string} spec
	 * @returns {Array<{ path: string, rule: string }>}
	 */
	evidence(scope, spec) {
		return this.memo.get(`evidence:${scope}\0${spec}`, () => {
			const rooted = join(scope, spec)
			if (this.kind(rooted) === 'file') return [{ path: rooted, rule: 'project path' }]
			const slash = spec.indexOf('/')
			if (slash < 1) return []
			const head = spec.slice(0, slash)
			const rest = spec.slice(slash + 1)
			/** @type {Array<{ path: string, rule: string }>} */
			const found = []
			for (const lib of this.packageInfo(scope).libs) {
				const libDir = join(scope, lib)
				if (!isInside(libDir) || this.kind(libDir) !== 'dir') continue
				const literal = join(libDir, spec)
				if (this.kind(literal) === 'file') {
					found.push({ path: literal, rule: 'library path' })
					continue
				}
				if (this.kind(join(libDir, head)) === 'dir' && !head.startsWith('@')) {
					const library = join(libDir, head)
					const hit = this.packageInfo(library)
						.src.map((src) => join(library, src, rest))
						.find((p) => this.kind(p) === 'file')
					if (hit) {
						found.push({ path: hit, rule: 'library source directory' })
						continue
					}
				}
				// Below node_modules a directory is always named after its package, so only other directories need this.
				if (posix.basename(lib) === 'node_modules') continue
				for (const name of this.list(libDir)) {
					const library = join(libDir, name)
					if (this.kind(library) !== 'dir') continue
					for (const dir of [library, ...this.packageInfo(library).src.map((src) => join(library, src))]) {
						const packageName = this.kind(join(dir, 'package.json')) === 'file' ? this.packageInfo(dir).name : undefined
						if (packageName === undefined || !spec.startsWith(`${packageName}/`)) continue
						const hit = join(dir, spec.slice(packageName.length + 1))
						if (this.kind(hit) === 'file') found.push({ path: hit, rule: `package name ${packageName}` })
					}
				}
			}
			return found
		})
	}

	/**
	 * Libraries that hold a file with the same tail. Only used to make an error actionable, never to resolve.
	 * @param {string} spec
	 */
	suggestions(spec) {
		const segments = spec.split('/')
		/** @type {string[]} */
		const found = []
		for (const lib of this.packageInfo('').libs) {
			if (posix.basename(lib) === 'node_modules' || !isInside(lib) || this.kind(lib) !== 'dir') continue
			for (const name of this.list(lib)) {
				for (let skip = 1; skip < segments.length; skip++) {
					const library = join(lib, name)
					const hit = ['', 'src', 'contracts'].find(
						(src) => this.kind(join(library, src, ...segments.slice(skip))) === 'file',
					)
					if (hit === undefined) continue
					found.push(`${segments.slice(0, skip).join('/')}/=${join(library, hit)}/`)
					break
				}
			}
		}
		return found
	}

	/**
	 * @param {string} importer
	 * @param {string} spec
	 * @returns {Resolution}
	 */
	resolve(importer, spec) {
		return this.memo.get(`resolve:${importer}\0${spec}`, () => {
			const details = { importer, spec }
			if (isRelative(spec)) {
				const target = join(parent(importer), spec)
				if (!isInside(target)) {
					throw new LinkError('ESCAPES_PROJECT', `${spec} imported by ${importer} leaves the project`, details)
				}
				if (this.kind(target) !== 'file') {
					throw new LinkError('UNRESOLVED', `${spec} imported by ${importer} does not exist at ${target}`, details)
				}
				return { path: this.real(target, importer, spec), rule: 'relative', scope: '' }
			}

			/** @type {string[]} */
			const missing = []
			const declared = (/** @type {string} */ scope, /** @type {Remapping | undefined} */ remapping) => {
				if (!remapping) return undefined
				const absoluteRoot = this.host.root?.replaceAll('\\', '/')
				let target = remapping.target
				if (posix.isAbsolute(target) && absoluteRoot && target.startsWith(`${absoluteRoot}/`)) {
					target = target.slice(absoluteRoot.length + 1)
				} else if (!posix.isAbsolute(target)) target = join(scope, target)
				const rest = spec.slice(remapping.prefix.length)
				const file = posix.normalize(`${target}${rest}`)
				if (!isInside(file) || !file.startsWith(posix.normalize(target).replace(/^\.\/?$/, ''))) {
					throw new LinkError(
						'ESCAPES_PROJECT',
						`${spec} imported by ${importer} leaves ${remapping.target}, declared in ${remapping.source}`,
						details,
					)
				}
				if (this.kind(file) === 'file') {
					return { path: this.real(file, importer, spec), rule: `declared in ${remapping.source}`, scope }
				}
				missing.push(`${file} (declared in ${remapping.source})`)
				return undefined
			}

			// A root remapping that names a context is an explicit instruction about that library, so it wins.
			const override = selectRemapping(
				this.packageInfo('').remappings.filter((remapping) => remapping.context !== ''),
				importer,
				spec,
			)
			const overridden = declared('', override)
			if (overridden) return overridden

			for (const scope of this.scopes(parent(importer))) {
				const remapping = selectRemapping(this.packageInfo(scope).remappings, importer, spec)
				const answer = declared(scope, remapping)
				if (answer) return answer
				if (remapping) continue
				const files = new Map(
					this.evidence(scope, spec).map(({ path: p, rule }) => [this.real(p, importer, spec), rule]),
				)
				if (files.size > 1) {
					const candidates = [...files.keys()]
					throw new LinkError(
						'AMBIGUOUS',
						`${spec} imported by ${importer} has ${files.size} candidates: ${candidates.join(', ')}. Declare one in remappings.txt.`,
						{ ...details, candidates },
					)
				}
				for (const [file, rule] of files) return { path: file, rule, scope }
			}
			const candidates = this.suggestions(spec)
			throw new LinkError(
				'UNRESOLVED',
				[
					`${spec} imported by ${importer} was not found.`,
					...missing.map((file) => `Missing: ${file}.`),
					...(candidates.length > 0 ? [`Possible remappings: ${candidates.join(', ')}`] : []),
				].join(' '),
				{ ...details, candidates },
			)
		})
	}

	/** @param {string} file */
	module(file) {
		return this.memo.get(`module:${file}`, () => {
			const text = this.text(file)
			const specs = [...new Set(scanSolidityImports(text).map(({ path: spec }) => spec))]
			return {
				text,
				scope: /** @type {string} */ (this.scopes(parent(file))[0]),
				imports: specs.map((spec) => {
					const { path: target, rule, scope } = this.resolve(file, spec)
					return { spec, target, rule, scope }
				}),
			}
		})
	}

	/**
	 * Walks the import graph one wave at a time. Yields the files each wave needs and expects them in `texts`.
	 * @param {string[]} entries
	 * @returns {Generator<string[], LinkedProject, void>}
	 */
	*walk(entries) {
		/** @type {Map<string, LinkedModule>} */
		const modules = new Map()
		/** @type {Map<string, unknown>} */
		const failures = new Map()
		for (const entry of entries) {
			if (this.kind(entry) !== 'file') throw new LinkError('UNRESOLVED', `Entry ${entry} does not exist`)
		}
		let frontier = [...new Set(entries)]
		while (frontier.length > 0) {
			/** @type {Set<string>} */
			const next = new Set()
			/** @type {Set<string>} */
			const pending = new Set()
			for (const file of frontier) {
				if (modules.has(file) || failures.has(file)) continue
				try {
					const module = this.module(file)
					modules.set(file, module)
					for (const { target } of module.imports) if (!modules.has(target)) next.add(target)
				} catch (error) {
					if (!(error instanceof Pending)) {
						failures.set(file, error)
						continue
					}
					pending.add(error.path)
					next.add(file)
				}
			}
			for (const file of next) if (!modules.has(file) && !this.texts.has(file)) pending.add(file)
			if (pending.size > 0) yield [...pending]
			frontier = [...next]
		}
		// The order files were loaded in depends on what was cached. Output and errors must not.
		const ordered = new Map()
		const order = new Set(entries)
		for (const file of order) {
			if (failures.has(file)) throw failures.get(file)
			const module = /** @type {LinkedModule} */ (modules.get(file))
			ordered.set(file, module)
			for (const { target } of module.imports) order.add(target)
		}
		return mergeIdentical(entries, ordered)
	}

	/**
	 * @param {string[]} entries
	 * @returns {LinkedProject}
	 */
	linkSync(entries) {
		const { readSync } = this.host
		if (!readSync) throw new Error('This host only supports link()')
		const walk = this.walk(entries)
		for (let step = walk.next(); ; step = walk.next()) {
			if (step.done) return step.value
			for (const file of step.value) this.texts.set(file, readSync(file))
		}
	}

	/**
	 * @param {string[]} entries
	 * @returns {Promise<LinkedProject>}
	 */
	async link(entries) {
		const walk = this.walk(entries)
		for (let step = walk.next(); ; step = walk.next()) {
			if (step.done) return step.value
			await Promise.all(step.value.map(async (file) => this.texts.set(file, await this.host.read(file))))
		}
	}
}

const digest = (/** @type {string} */ value) => createHash('sha256').update(value).digest('base64')

/**
 * Two copies of one library version would give two incompatible `IERC20` types. Files are merged when they have the
 * same path in their package, the same contents, and imports that are recursively the same.
 * Different versions never merge.
 * @param {string[]} entries
 * @param {Map<string, LinkedModule>} modules
 * @returns {LinkedProject}
 */
const mergeIdentical = (entries, modules) => {
	/** @type {Map<string, number>} */
	const seen = new Map()
	const own = new Map(
		[...modules].map(([file, { text, scope }]) => {
			const key = `${scope === '' ? file : file.slice(scope.length + 1)}\0${text}`
			seen.set(key, (seen.get(key) ?? 0) + 1)
			return [file, key]
		}),
	)
	if (seen.size === modules.size) return { entries, modules, merged: new Map() }

	let classes = new Map([...own].map(([file, key]) => [file, digest(key)]))
	for (let count = 0, next = new Set(classes.values()).size; next > count; ) {
		count = next
		/** @type {Map<string, string>} */
		const refined = new Map()
		for (const [file, { imports }] of modules) {
			refined.set(
				file,
				digest([classes.get(file), ...imports.map(({ spec, target }) => `${spec}\0${classes.get(target)}`)].join('\n')),
			)
		}
		classes = refined
		next = new Set(classes.values()).size
	}

	/** @type {Map<string, string>} */
	const keep = new Map()
	const rank = (/** @type {string} */ file) => [entries.includes(file) ? 0 : 1, file.split('/').length, file]
	for (const file of [...modules.keys()].sort((a, b) => {
		const [entryA, depthA] = rank(a)
		const [entryB, depthB] = rank(b)
		return Number(entryA) - Number(entryB) || Number(depthA) - Number(depthB) || (a < b ? -1 : 1)
	})) {
		const id = /** @type {string} */ (classes.get(file))
		if (!keep.has(id)) keep.set(id, file)
	}
	const canonical = (/** @type {string} */ file) => /** @type {string} */ (keep.get(classes.get(file) ?? ''))
	/** @type {Map<string, string>} */
	const merged = new Map()
	/** @type {Map<string, LinkedModule>} */
	const result = new Map()
	for (const [file, { text, scope, imports }] of modules) {
		if (canonical(file) !== file && !entries.includes(file)) {
			merged.set(file, canonical(file))
			continue
		}
		result.set(file, { text, scope, imports: imports.map((item) => ({ ...item, target: canonical(item.target) })) })
	}
	return { entries, modules: result, merged }
}
