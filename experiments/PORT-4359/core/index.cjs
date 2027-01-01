// Drop-in replacement for the `tevm_resolutions_rs.freebsd-x64.node` addon.
//
// It exports the two functions that `@tevm/resolutions-rs` reads from its
// platform package, with the signatures in `packages/resolutions-rs/index.d.ts`.
// Path rules follow `packages/resolutions-rs/src/resolve_import_path.rs`, where
// POSIX paths are byte strings split on `/`. All I/O goes through `node:fs`, so
// nothing here depends on the libc, kernel ABI or CPU of the host.
'use strict'

const fs = require('node:fs')
const { isBuiltin } = require('node:module')
const { join } = require('node:path')

/** Longest stretch of synchronous work before the event loop gets a turn. */
const SLICE_MS = 2
/** Above this mean read time, reads move to the libuv pool and run in parallel. */
const SLOW_READ_MS = 0.5
const PARALLEL_READS = 32
/** Reads that decide which of the two applies. */
const PROBE_READS = 3

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const SCAN_ERRORS = new Map([
	[-1, 'unterminated string'],
	[-2, 'unterminated comment'],
	[-3, 'unbalanced brace'],
	[-4, 'unknown character'],
	[-5, 'malformed import or pragma'],
])

const core = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(join(__dirname, 'core.wasm')))).exports
let memory = Buffer.alloc(0)

/** Reserves `size` bytes of linear memory and refreshes the view if it grew. */
const reserve = (size) => {
	const at = core.reserve(size)
	if (at === 0) throw new RangeError(`Cannot reserve ${size} bytes for a Solidity source`)
	if (memory.buffer !== core.memory.buffer) memory = Buffer.from(core.memory.buffer)
	return at
}

class ResolveFailure extends Error {
	constructor(kind, contextPath, detail) {
		super(`${kind} { context_path: ${JSON.stringify(contextPath)}, cause: ${detail} }`)
		this.kind = kind
	}
}

const parseError = (file, detail) => new ResolveFailure('ParseError', file, detail)

// --- Sources ---------------------------------------------------------------

/**
 * Scans the source that occupies `size` reserved bytes at `at`.
 * The result owns its strings, so the memory can be reused immediately.
 */
const parse = (file, at, size) => {
	const count = core.scan(size)
	const ascii = core.non_ascii() === 0
	const decode = ascii
		? (start, end) => memory.toString('latin1', at + start, at + end)
		: (start, end) => UTF8.decode(memory.subarray(at + start, at + end))
	let raw
	try {
		raw = decode(0, size)
	} catch {
		throw new ResolveFailure('ReadError', file, '"stream did not contain valid UTF-8"')
	}
	if (count < 0) throw parseError(file, SCAN_ERRORS.get(count))
	const records = new Uint32Array(memory.buffer, core.records(size), count * 2)
	const literals = []
	const between = []
	let cursor = 0
	for (let i = 0; i < records.length; i += 2) {
		const start = records[i]
		const end = records[i + 1]
		// An ASCII source has one UTF-16 unit per byte, so slices share its storage.
		between.push(ascii ? raw.slice(cursor, start) : decode(cursor, start))
		const literal = memory.toString('latin1', at + start, at + end)
		literals.push({ quote: literal[0], original: literal.slice(1, -1) })
		cursor = end
	}
	if (count > 0) between.push(ascii ? raw.slice(cursor) : decode(cursor, size))
	return { file, raw, literals, between }
}

const parseText = (file, code) => {
	const size = Buffer.byteLength(code)
	const at = reserve(size)
	return parse(file, at, memory.write(code, at, size, 'utf8'))
}

const parseBytes = (file, bytes) => {
	const at = reserve(bytes.length)
	bytes.copy(memory, at)
	return parse(file, at, bytes.length)
}

/** Reads a regular file straight into linear memory, without a staging buffer. */
const parseFile = (file) => {
	const fd = fs.openSync(file, 'r')
	try {
		const { size } = fs.fstatSync(fd)
		if (size === 0) return parseBytes(file, fs.readFileSync(fd))
		const at = reserve(size)
		let filled = 0
		while (filled < size) {
			const got = fs.readSync(fd, memory, at + filled, size - filled, null)
			if (got === 0) break
			filled += got
		}
		return parse(file, at, filled)
	} finally {
		fs.closeSync(fd)
	}
}

const readError = (file, cause) =>
	cause instanceof ResolveFailure || cause instanceof AggregateError || cause instanceof RangeError
		? cause
		: new ResolveFailure('ReadError', file, JSON.stringify(cause.message))

// --- Import literals -------------------------------------------------------

const ESCAPES = { n: 10, r: 13, t: 9, '\\': 92, "'": 39, '"': 34 }

/** Decodes the escapes of an import literal. Every source byte is ASCII here. */
const decodeLiteral = (text, file) => {
	if (!text.includes('\\')) return text
	const bytes = []
	for (const [unit, hex, unicode, simple] of text.matchAll(
		/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|([nrt\\'"])|\r?\n)|[\s\S]/g,
	)) {
		if (hex) bytes.push(Number.parseInt(hex, 16))
		else if (simple) bytes.push(ESCAPES[simple])
		else if (unicode) {
			const code = Number.parseInt(unicode, 16)
			if (code < 0x80) bytes.push(code)
			else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63))
			else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
		} else if (unit === '\\') throw parseError(file, 'invalid escape in import path')
		else if (unit.length === 1) bytes.push(unit.charCodeAt(0))
	}
	try {
		return UTF8.decode(Uint8Array.from(bytes))
	} catch {
		throw parseError(file, 'import path is not valid UTF-8')
	}
}

/** Encodes a resolved path as a Solidity string that keeps the original quote. */
const quoted = (text, quote) => {
	if (/^[ !#-&(-[\]-~]*$/.test(text)) return quote + text + quote
	let out = quote
	for (const byte of Buffer.from(text)) {
		const char = String.fromCharCode(byte)
		if (char === '\\' || char === quote) out += `\\${char}`
		else out += byte >= 0x20 && byte < 0x7f ? char : `\\x${byte.toString(16).padStart(2, '0')}`
	}
	return out + quote
}

// --- Paths -----------------------------------------------------------------

const parentOf = (path) => {
	const parts = path.split('/').filter((part, i) => part !== '' && (part !== '.' || i === 0))
	if (parts.length === 0) return path
	parts.pop()
	return (path.startsWith('/') ? '/' : '') + parts.join('/')
}

const append = (base, rest) => (base === '' || base.endsWith('/') ? base + rest : `${base}/${rest}`)

/** Applies `path` on top of `base`. `..` at the top stays there. */
const normalize = (base, path) => {
	const parts = []
	for (const part of `${base}/${path}`.split('/')) {
		if (part === '..') parts.pop()
		else if (part !== '' && part !== '.') parts.push(part)
	}
	return (base.startsWith('/') ? '/' : '') + parts.join('/')
}

/** Two spellings of a path that differ only in `//` or `/./` name one module. */
const moduleKey = (path) => (/\/(?:\.?\/|\.?$)/.test(path) ? path.replace(/\/(?:\.?(?:\/|$))+/g, '/') : path)

const isFile = (path) => fs.statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
const isDirectory = (path) => fs.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
const quiet = (probe, path) => {
	try {
		return probe(path)
	} catch {
		return false
	}
}

/** The directory that a source's relative imports start from. */
const contextOf = (file) => {
	const stat = quiet((path) => fs.statSync(path, { throwIfNoEntry: false }), file)
	return stat && !stat.isFile() ? file : parentOf(file)
}

/** Import resolution for one call. Lookups are cached for its duration only. */
class Resolver {
	constructor(remappings, libs) {
		this.libs = libs ?? []
		// A stable sort keeps the first target of duplicate prefixes in front.
		this.remappings = [...(remappings ?? [])].sort((a, b) => Buffer.byteLength(b[0]) - Buffer.byteLength(a[0]))
		this.found = new Map()
		this.roots = new Map()
	}

	resolve(directory, file, path) {
		if (path.includes('\0')) throw this.invalid(file, path, 'NUL in import path')
		if (/^\.\.?(?:\/|$)/.test(path)) return normalize(directory, path)
		const mapping = this.remappings.find(([prefix]) => path.startsWith(prefix))
		const key = mapping ? path : `${directory}\0${path}`
		let result = this.found.get(key)
		if (result === undefined) {
			result = mapping ? this.remap(mapping, file, path) : this.search(directory, file, path)
			this.found.set(key, result)
		}
		return result
	}

	invalid(file, path, reason) {
		return new ResolveFailure(
			'PathResolutionError',
			file,
			`InvalidRelativePath { import_path: ${JSON.stringify(path)}, err: ${JSON.stringify(reason)} }`,
		)
	}

	remap([prefix, target], file, path) {
		const suffix = []
		for (const part of path
			.slice(prefix.length)
			.replace(/^[/\\]+/, '')
			.split('/')) {
			if (part === '..') {
				if (suffix.pop() === undefined) throw this.invalid(file, path, 'path leaves remapping target')
			} else if (part !== '' && part !== '.') suffix.push(part)
		}
		const reason = this.escapes(target, suffix)
		if (reason) throw this.invalid(file, path, reason)
		return append(target, suffix.join('/'))
	}

	/** Checks the nearest existing ancestor, so a symlink cannot leave the target. */
	escapes(target, suffix) {
		let root = this.roots.get(target)
		if (root === undefined) {
			try {
				root = fs.realpathSync.native(target === '' ? '.' : target)
			} catch (error) {
				if (error.code !== 'ENOENT') return error.message
				root = null
			}
			this.roots.set(target, root)
		}
		if (root === null) return undefined
		for (let length = suffix.length; length > 0; length--) {
			const ancestor = append(target, suffix.slice(0, length).join('/'))
			try {
				const real = fs.realpathSync.native(ancestor)
				return real === root || real.startsWith(append(root, '')) ? undefined : 'path leaves remapping target'
			} catch (error) {
				const dangling = () => fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()
				if (error.code !== 'ENOENT' || quiet(dangling)) return error.message
			}
		}
		return undefined
	}

	/** Node resolution from the source, then each library directory. */
	search(directory, file, path) {
		const hit =
			this.require(directory, path) ??
			this.libs.reduce((found, lib) => found ?? this.load(append(lib, path)) ?? this.require(lib, path), undefined)
		if (hit !== undefined) return hit
		throw new ResolveFailure(
			'PathResolutionError',
			file,
			`NotFoundAbsolutePath { import_path: ${JSON.stringify(path)} }`,
		)
	}

	require(directory, path) {
		// `node-resolve` 2.2, which the addon uses, returns a builtin's name unchanged.
		if (/^[a-z]\w*$/.test(path) && isBuiltin(path)) return path
		if (path.startsWith('/')) return this.load(path)
		for (let at = directory; ; at = parentOf(at)) {
			const modules = append(at, 'node_modules')
			const hit = quiet(isDirectory, modules) ? this.load(append(modules, path)) : undefined
			if (hit !== undefined || at === '' || at === '/') return hit
		}
	}

	load(path) {
		const hit = this.asFile(path) ?? this.asDirectory(path)
		return hit === undefined ? undefined : fs.realpathSync.native(hit)
	}

	asFile(path) {
		return ['', '.js', '.json', '.node'].map((extension) => path + extension).find((name) => quiet(isFile, name))
	}

	asDirectory(path) {
		let main
		try {
			main = JSON.parse(fs.readFileSync(append(path, 'package.json'), 'utf8'))?.main
		} catch {
			// A missing or malformed manifest falls through to the index files.
		}
		const target = typeof main === 'string' ? (main.startsWith('/') ? main : append(path, main)) : undefined
		const hit = target === undefined ? undefined : (this.asFile(target) ?? this.asDirectory(target))
		return (
			hit ?? ['.js', '.json', '.node'].map((ext) => append(path, `index${ext}`)).find((name) => quiet(isFile, name))
		)
	}
}

/** Resolves every import of a parsed source, or throws all failures together. */
const link = ({ file, literals }, directory, resolver) => {
	const failures = []
	const imports = []
	for (const { original } of literals) {
		try {
			const absolute = resolver.resolve(directory, file, decodeLiteral(original, file))
			imports.push({ original, absolute, updated: absolute })
		} catch (error) {
			if (!(error instanceof ResolveFailure)) throw error
			failures.push(error)
			if (error.kind === 'ParseError') break
		}
	}
	if (failures.length > 0) throw new AggregateError(failures)
	return imports
}

const toModule = (source, imports) => ({
	id: source.file,
	code: source.literals.reduce(
		(code, { quote }, i) => code + quoted(imports[i].updated, quote) + source.between[i + 1],
		source.between[0] ?? source.raw,
	),
	rawCode: source.raw,
	importedIds: imports.map(({ absolute }) => absolute),
})

// --- Public functions ------------------------------------------------------

const invalidArgument = (code, message) => Object.assign(new Error(message), { code })

const requireString = (value) => {
	if (typeof value !== 'string') {
		throw invalidArgument('StringExpected', `Expected a string, received ${typeof value}`)
	}
	return value
}

/** Copies the arguments, so a caller can change its arrays while a call runs. */
const checked = (filePath, code, remappings, libs) => {
	requireString(filePath)
	requireString(code)
	for (const list of [remappings, libs]) {
		if (list != null && !Array.isArray(list)) throw invalidArgument('ArrayExpected', 'Expected an array')
	}
	const pairs = remappings?.map((pair) => {
		if (!Array.isArray(pair) || pair.length < 2) throw invalidArgument('InvalidArg', 'Array length < 2')
		return [requireString(pair[0]), requireString(pair[1])]
	})
	return new Resolver(pairs, libs?.map(requireString))
}

const failWith = (prefix, error) => {
	const failures = error instanceof AggregateError ? error.errors : [error]
	return Object.assign(
		new Error(`${prefix}: [${failures.map(({ message }) => message).join(', ')}]`, { cause: error }),
		{
			code: 'GenericFailure',
		},
	)
}

const buildGraph = async (filePath, code, resolver) => {
	const modules = {}
	const scheduled = new Set([moduleKey(filePath)])
	const queue = []
	const add = (source, directory) => {
		const imports = link(source, directory, resolver)
		modules[source.file] = toModule(source, imports)
		for (const { absolute } of imports) {
			const key = moduleKey(absolute)
			if (scheduled.has(key)) continue
			scheduled.add(key)
			queue.push(absolute)
		}
	}
	let sliceStart = performance.now()
	add(parseText(filePath, code), contextOf(filePath))

	let next = 0
	let readMs = 0
	while (next < queue.length && (next < PROBE_READS || readMs / next < SLOW_READ_MS)) {
		if (performance.now() - sliceStart > SLICE_MS) {
			await new Promise(setImmediate)
			sliceStart = performance.now()
		}
		const file = queue[next++]
		const started = performance.now()
		let source
		try {
			source = parseFile(file)
		} catch (error) {
			throw readError(file, error)
		}
		readMs += performance.now() - started
		add(source, parentOf(file))
	}
	// The files are on slow storage, or there are none left.
	await new Promise((resolve, reject) => {
		let pending = 0
		let failed = false
		const pump = () => {
			while (pending < PARALLEL_READS && next < queue.length) {
				const file = queue[next++]
				pending++
				fs.readFile(file, (error, bytes) => {
					pending--
					if (failed) return
					try {
						if (error) throw error
						add(parseBytes(file, bytes), parentOf(file))
						pump()
					} catch (cause) {
						failed = true
						reject(readError(file, cause))
					}
				})
			}
			if (pending === 0) resolve()
		}
		pump()
	})
	return modules
}

module.exports.resolveImportsJs = (filePath, code, remappings, libs) => {
	const resolver = checked(filePath, code, remappings, libs)
	try {
		return Promise.resolve(link(parseText(filePath, code), contextOf(filePath), resolver))
	} catch (error) {
		return Promise.reject(failWith('Failed to resolve imports', error))
	}
}

module.exports.moduleFactoryJs = (filePath, code, remappings, libs) => {
	const resolver = checked(filePath, code, remappings, libs)
	return buildGraph(filePath, code, resolver).catch((error) => {
		throw failWith('Failed to create module factory', error)
	})
}
