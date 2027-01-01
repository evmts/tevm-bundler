'use strict'
/**
 * PORT-4360 experiment: one binary-free module-graph engine for hosts that have no prebuilt addon.
 *
 * The exported names, argument order and result shape follow `@tevm/resolutions-rs`
 * (`resolveImportsJs`, `moduleFactoryJs`), so both can run on the same input. The file uses only
 * Node built-ins and syntax that Node 11 parses. Official builds end there for ARMv6 and at Node 22 for ARMv7.
 *
 * Three ideas do the work:
 *  1. Bounded lexing. Nothing after the last `import` in a file can change its imports, so only the
 *     text up to that offset is tokenized. The offset comes from one native substring search.
 *  2. A session keeps every parsed module and re-reads only files whose stat stamp moved.
 *  3. Reads are synchronous while the disk answers at once. One slow read moves the next batch to the
 *     thread pool, because a cold SD card is where one read at a time loses.
 *
 * Lookups of non-relative imports are never cached between calls, so a new file or symlink is always seen.
 */
const fs = require('fs')
const path = require('path')
const { performance } = require('perf_hooks')
const { promisify } = require('util')

const KEYWORD = 'import'
/** The inside of a string literal. A backslash also covers a CRLF line continuation. */
const inside = (quote) => String.raw`[^${quote}\\\n\r]*(?:\\(?:\r\n|[\s\S])[^${quote}\\\n\r]*)*`
/** Tokens that can contain or hide `import`. The regex engine skips everything else. */
const TOKEN = new RegExp(
	[
		String.raw`\/\/[^\n\r]*`,
		String.raw`\/\*[\s\S]*?(?:\*\/|$)`,
		`"${inside('"')}"?`,
		`'${inside("'")}'?`,
		String.raw`(?<![\w$])import(?![\w$])`,
	].join('|'),
	'g',
)
const TRIVIA = /[ \t\r\n]+|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//y
/** One word, one punctuator or one complete string literal. */
const PART = new RegExp(String.raw`([A-Za-z_$][\w$]*)|([{},*;])|("${inside('"')}"|'${inside("'")}')`, 'y')
/** `T` is the path string, `I` an identifier. Keywords keep their own letter. */
const GRAMMAR = /^(?:T(?:aI)?|\*aIfT|\{I(?:aI)?(?:,I(?:aI)?)*\}fT);$/

/** Node tries these when a package path has no such file. */
const EXTENSIONS = ['.js', '.json', '.node']
const STAMP_FIELDS = ['ctimeMs', 'mtimeMs', 'size', 'ino', 'dev']
/** How long after its last change a file may still change without a visible stamp change (FAT stores 2 s steps). */
const RACY_MS = 2000
/** The async entry points give the event loop a turn after this much synchronous work. */
const SLICE_MS = 8
/** A cached read takes far less than this, so a slower one means the disk is being waited for. */
const SLOW_READ_MS = 1
/** Files per read-ahead batch. It doubles while the disk stays slow, so one hiccup costs little. */
const READ_AHEAD_MIN = 8
const READ_AHEAD_MAX = 64

class ResolutionError extends Error {
	constructor(code, message, file, specifier) {
		super(`${message}${specifier === undefined ? '' : ` "${specifier}"`} (${file})`)
		this.name = 'ResolutionError'
		this.code = code
		this.file = file
		this.specifier = specifier
	}
}

/** Decodes a Solidity string body. Hex escapes are bytes, so a character can span several of them. */
const decode = (raw, file) => {
	if (raw.indexOf('\\') === -1) return raw
	const parts = []
	let plain = 0
	for (let i = raw.indexOf('\\'); i !== -1; i = raw.indexOf('\\', plain)) {
		if (i > plain) parts.push(Buffer.from(raw.slice(plain, i), 'utf8'))
		const kind = raw[i + 1]
		const simple = { '\\': '\\', '"': '"', "'": "'", n: '\n', r: '\r', t: '\t' }[kind]
		const digits = kind === 'x' ? 2 : kind === 'u' ? 4 : 0
		plain = i + 2 + digits
		if (simple !== undefined) parts.push(Buffer.from(simple))
		else if (digits > 0) {
			const hex = raw.slice(i + 2, plain)
			const value = Number.parseInt(hex, 16)
			// Solidity encodes each `\u` escape by itself, so half of a surrogate pair is never valid.
			const isHalf = digits === 4 && value >= 0xd800 && value <= 0xdfff
			if (hex.length !== digits || /[^\da-fA-F]/.test(hex) || isHalf) {
				throw new ResolutionError('BAD_ESCAPE', 'Invalid escape in import path', file, raw)
			}
			parts.push(digits === 2 ? Buffer.from([value]) : Buffer.from(String.fromCharCode(value), 'utf8'))
		} else if (kind === '\n') continue
		else if (kind === '\r') plain += raw[plain] === '\n' ? 1 : 0
		else throw new ResolutionError('BAD_ESCAPE', 'Invalid escape in import path', file, raw)
	}
	parts.push(Buffer.from(raw.slice(plain), 'utf8'))
	const bytes = Buffer.concat(parts)
	const text = bytes.toString('utf8')
	if (!Buffer.from(text, 'utf8').equals(bytes)) {
		throw new ResolutionError('BAD_ESCAPE', 'Import path is not valid UTF-8', file, raw)
	}
	return text
}

/** Trivia has its own pattern. As a prefix of `PART` it could backtrack into a comment and read a token there. */
const skipTrivia = (code, from) => {
	let at = from
	TRIVIA.lastIndex = at
	while (TRIVIA.test(code)) at = TRIVIA.lastIndex
	return at
}

/** Reads the directive that follows an `import` keyword ending at `from`. */
const readDirective = (code, from, file) => {
	let shape = ''
	let start = -1
	let end = -1
	let next = from
	while (!shape.endsWith(';')) {
		PART.lastIndex = skipTrivia(code, next)
		const token = PART.exec(code)
		if (token === null) throw new ResolutionError('BAD_IMPORT', 'Malformed import directive', file)
		next = PART.lastIndex
		if (token[3] !== undefined) {
			shape += 'T'
			end = next
			start = end - token[3].length
		} else if (token[2] !== undefined) shape += token[2]
		else shape += token[1] === 'as' ? 'a' : token[1] === 'from' ? 'f' : 'I'
	}
	// `from` is an ordinary identifier outside its keyword position.
	if (!GRAMMAR.test(shape) && !GRAMMAR.test(shape.replace(/f(?!T)/g, 'I'))) {
		throw new ResolutionError('BAD_IMPORT', 'Malformed import directive', file)
	}
	const original = code.slice(start + 1, end - 1)
	return { start, end, next, original, specifier: decode(original, file) }
}

/** Returns the import directives of one source text, in order. */
const scanImports = (code, file) => {
	const last = code.lastIndexOf(KEYWORD)
	if (last === -1) return []
	const after = code.slice(last + KEYWORD.length, last + KEYWORD.length + 1)
	const head = code.slice(0, last + KEYWORD.length)
	const found = []
	TOKEN.lastIndex = 0
	for (let token = TOKEN.exec(head); token !== null; token = TOKEN.exec(head)) {
		if (token[0] !== KEYWORD) continue
		const from = TOKEN.lastIndex
		// The cut hides the character after the last keyword, as in `important`.
		if (from === head.length && /[\w$]/.test(after)) break
		const directive = readDirective(code, from, file)
		found.push(directive)
		if (directive.next >= head.length) break
		TOKEN.lastIndex = directive.next
	}
	return found
}

/** Encodes a resolved path as the body of a Solidity string that is quoted with `quote`. */
const encode = (value, quote) => {
	if (!/[^\x20-\x7e]|["'\\]/.test(value)) return value
	let out = ''
	for (const byte of Buffer.from(value, 'utf8')) {
		const char = String.fromCharCode(byte)
		if (byte < 0x20 || byte > 0x7e) out += `\\x${byte.toString(16).padStart(2, '0')}`
		else out += char === quote || char === '\\' ? `\\${char}` : char
	}
	return out
}

const rewrite = (code, directives, targets) => {
	if (directives.length === 0) return code
	let out = ''
	let cursor = 0
	directives.forEach(({ start, end }, i) => {
		const quote = code[start]
		out += code.slice(cursor, start + 1) + encode(targets[i], quote) + quote
		cursor = end
	})
	return out + code.slice(cursor)
}

const quietly = (stat) => (file) => {
	try {
		return stat(file, { throwIfNoEntry: false })
	} catch {
		return undefined
	}
}
const statOf = quietly(fs.statSync)
const linkStatOf = quietly(fs.lstatSync)
const isFile = (file) => {
	const stat = statOf(file)
	return stat === undefined ? false : stat.isFile()
}
const isWithin = (root, file) => file === root || file.startsWith(root.endsWith('/') ? root : `${root}/`)
const isRelative = (specifier) => /^\.\.?(?:\/|$)/.test(specifier)

/** Resolves one import. A new instance serves each call, so its memo can never outlive a change on disk. */
class Lookup {
	constructor(remappings, libs) {
		this.remappings = remappings
		this.libs = libs
		this.memo = new Map()
		this.packageRoots = new Map()
		this.realDirectories = new Map()
	}

	resolve(directory, specifier, file) {
		if (specifier.indexOf('\0') !== -1) throw new ResolutionError('BAD_PATH', 'NUL in import path', file, specifier)
		if (isRelative(specifier)) return path.posix.join(directory, specifier).replace(/(.)\/$/, '$1')
		for (const [prefix, target] of this.remappings) {
			if (specifier.startsWith(prefix))
				return this.once(target, specifier, () => this.remap(prefix, target, specifier, file))
		}
		return this.once(directory, specifier, () => {
			let hit = this.fromPackages(specifier, directory)
			for (let i = 0; hit === undefined && i < this.libs.length; i++) {
				hit = this.asModule(`${this.libs[i]}/${specifier}`) || this.fromPackages(specifier, this.libs[i])
			}
			if (hit === undefined) throw new ResolutionError('NOT_FOUND', 'Cannot resolve import', file, specifier)
			return this.canonical(hit)
		})
	}

	once(scope, specifier, compute) {
		const key = `${scope}\0${specifier}`
		let value = this.memo.get(key)
		if (value === undefined) {
			value = compute()
			this.memo.set(key, value)
		}
		return value
	}

	remap(prefix, target, specifier, file) {
		const leaves = () => new ResolutionError('ESCAPES_TARGET', 'Import leaves its remapping target', file, specifier)
		const kept = []
		for (const part of specifier
			.slice(prefix.length)
			.replace(/^[/\\]+/, '')
			.split('/')) {
			if (part === '' || part === '.') continue
			if (part !== '..') kept.push(part)
			else if (kept.pop() === undefined) throw leaves()
		}
		const root = target.replace(/(.)\/+$/, '$1')
		const candidate = kept.length === 0 ? root : `${root === '/' ? '' : root}/${kept.join('/')}`
		const rootOnDisk = this.realpath(root)
		if (rootOnDisk === undefined) return candidate
		// Walk up to the nearest existing ancestor: a missing leaf must not hide a link that leaves the target.
		for (let at = candidate; at !== root; at = path.posix.dirname(at)) {
			const real = this.realpath(at)
			if (real !== undefined) {
				if (!isWithin(rootOnDisk, real)) throw leaves()
				break
			}
		}
		return candidate
	}

	/** Real path of an existing file. Files in one directory share its result, so most cost one `lstat`. */
	canonical(file) {
		const { dir, base } = path.posix.parse(file)
		const own = linkStatOf(file)
		if (own === undefined || own.isSymbolicLink() || base === '..' || base === '.' || base === '') {
			return fs.realpathSync.native(file)
		}
		let real = this.realDirectories.get(dir)
		if (real === undefined) {
			real = fs.realpathSync.native(dir)
			this.realDirectories.set(dir, real)
		}
		return `${real === '/' ? '' : real}/${base}`
	}

	/** Real path, or undefined when nothing has this name. A dangling link still counts as an error. */
	realpath(file) {
		try {
			return this.canonical(file)
		} catch (error) {
			if (error.code === 'ENOENT' && linkStatOf(file) === undefined) return undefined
			throw new ResolutionError('BAD_PATH', `Cannot follow path: ${error.code}`, file)
		}
	}

	fromPackages(specifier, directory) {
		if (specifier.startsWith('/')) return this.asModule(specifier)
		for (const root of this.rootsAbove(directory)) {
			const hit = this.asModule(`${root}/${specifier}`)
			if (hit !== undefined) return hit
		}
		return undefined
	}

	rootsAbove(directory) {
		let roots = this.packageRoots.get(directory)
		if (roots === undefined) {
			const parent = path.posix.dirname(directory)
			roots = parent === directory ? [] : this.rootsAbove(parent)
			const own = path.posix.join(directory, 'node_modules')
			const stat = statOf(own)
			const isPresent = stat === undefined ? false : stat.isDirectory()
			if (isPresent) roots = [own].concat(roots)
			this.packageRoots.set(directory, roots)
		}
		return roots
	}

	asModule(base) {
		return this.asFile(base) || this.asDirectory(base)
	}

	asFile(base) {
		return isFile(base) ? base : EXTENSIONS.map((ext) => base + ext).find(isFile)
	}

	asDirectory(base) {
		const manifest = `${base}/package.json`
		if (isFile(manifest)) {
			let main
			try {
				main = JSON.parse(fs.readFileSync(manifest, 'utf8')).main
			} catch {}
			const hit = typeof main === 'string' ? this.asModule(`${base}/${main}`) : undefined
			if (hit !== undefined) return hit
		}
		return EXTENSIONS.map((ext) => `${base}/index${ext}`).find(isFile)
	}
}

const statAsync = promisify(fs.stat)
const readFileAsync = promisify(fs.readFile)

/** Decodes module bytes and refuses text that lost data. Only a text with U+FFFD can have. */
const toSource = (bytes, file, importer) => {
	const code = bytes.toString('utf8')
	if (code.indexOf('\ufffd') !== -1 && !Buffer.from(code, 'utf8').equals(bytes)) {
		throw new ResolutionError('UNREADABLE', `Module imported by ${importer} is not valid UTF-8`, file)
	}
	return code
}

const readSource = (file, importer) => {
	let code
	try {
		code = fs.readFileSync(file, 'utf8')
	} catch (error) {
		throw new ResolutionError('UNREADABLE', `Cannot read module imported by ${importer}: ${error.code}`, file)
	}
	return code.indexOf('\ufffd') === -1 ? code : toSource(fs.readFileSync(file), file, importer)
}

const normalizeOptions = (remappings, libs) => {
	const pairs = remappings == null ? [] : Array.isArray(remappings) ? remappings : Object.entries(remappings)
	for (const pair of pairs) {
		if (!Array.isArray(pair) || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
			throw new TypeError('remappings must hold [prefix, target] string pairs')
		}
		if (pair[1] === '') throw new TypeError(`remapping target for "${pair[0]}" must not be empty`)
	}
	const roots = libs == null ? [] : Array.from(libs)
	if (roots.some((lib) => typeof lib !== 'string')) throw new TypeError('libs must hold strings')
	// The sort is stable, so the first of two identical prefixes wins.
	return { remappings: pairs.slice().sort((a, b) => b[0].length - a[0].length), libs: roots }
}

const checkEntry = (file, code) => {
	if (typeof file !== 'string' || !path.posix.isAbsolute(file)) throw new TypeError('filePath must be an absolute path')
	if (typeof code !== 'string') throw new TypeError('code must be a string')
}

/** Imports resolve from the directory of the importing file. An entry may also name a directory. */
const directoryOf = (file) => {
	const stat = statOf(file)
	return stat === undefined || stat.isFile() ? path.posix.dirname(file) : file
}

/**
 * Module graphs that stay warm between calls, for any number of entries.
 * `counters` describes the last finished call: files read, texts scanned and modules returned.
 */
class Session {
	constructor(options = {}) {
		Object.assign(this, normalizeOptions(options.remappings, options.libs))
		this.trustStamps = options.trustStamps !== false
		this.known = new Map()
		this.counters = { read: 0, scanned: 0, modules: 0 }
	}

	/** Returns the graph as a plain object keyed by module path. */
	moduleFactory(file, code) {
		const walk = this.walk(file, code, new Map())
		let step = walk.next()
		while (!step.done) step = walk.next()
		return step.value
	}

	async moduleFactoryAsync(file, code) {
		const ready = new Map()
		const walk = this.walk(file, code, ready)
		let ahead = READ_AHEAD_MIN
		let sliceEnd = performance.now() + SLICE_MS
		for (let step = walk.next(); ; step = walk.next()) {
			if (step.done) return step.value
			const { queue, next, readMs } = step.value
			if (readMs > SLOW_READ_MS && next < queue.length) {
				// The first read after this batch is synchronous again and decides about the next one.
				const batch = queue.slice(next, next + ahead)
				await Promise.all(batch.map(async (id) => ready.set(id, await this.fetch(id))))
				ahead = Math.min(ahead * 2, READ_AHEAD_MAX)
				sliceEnd = performance.now() + SLICE_MS
				continue
			}
			if (readMs > 0) ahead = READ_AHEAD_MIN
			if (performance.now() >= sliceEnd) {
				await new Promise((resume) => setImmediate(resume))
				sliceEnd = performance.now() + SLICE_MS
			}
		}
	}

	/** Visits modules in breadth-first order and pauses after each one. `ready` holds files that were read ahead. */
	*walk(file, code, ready) {
		checkEntry(file, code)
		const lookup = new Lookup(this.remappings, this.libs)
		const progress = { queue: [file], next: 0, readMs: 0, read: 0, scanned: 0 }
		const importers = new Map([[file, undefined]])
		const graph = {}
		while (progress.next < progress.queue.length) {
			const id = progress.queue[progress.next]
			const isEntry = progress.next++ === 0
			const module = isEntry ? this.accept(id, code, progress) : this.load(id, importers.get(id), ready, progress)
			const directory = isEntry ? directoryOf(id) : path.posix.dirname(id)
			const before = module.directory === directory ? module.targets : undefined
			// A relative import depends on nothing but its text and its directory. The others are looked up again.
			const targets = module.directives.map(({ specifier }, n) =>
				before !== undefined && isRelative(specifier) ? before[n] : lookup.resolve(directory, specifier, id),
			)
			if (before === undefined || targets.some((target, n) => target !== before[n])) {
				module.directory = directory
				module.targets = targets
				module.code = rewrite(module.rawCode, module.directives, targets)
			}
			// Callers get their own objects, so they cannot damage the warm state.
			graph[id] = { id, code: module.code, rawCode: module.rawCode, importedIds: targets.slice() }
			for (const target of targets) {
				if (!importers.has(target)) {
					importers.set(target, id)
					progress.queue.push(target)
				}
			}
			yield progress
		}
		this.counters = { read: progress.read, scanned: progress.scanned, modules: progress.queue.length }
		return graph
	}

	/** The entry text comes from the caller and can differ from the file on disk. */
	accept(id, code, progress) {
		const old = this.known.get(id)
		return old !== undefined && old.rawCode === code ? old : this.parse(id, code, undefined, progress)
	}

	isCurrent(module, stat) {
		if (!this.trustStamps || module === undefined || module.stamp === undefined || stat === undefined) return false
		return STAMP_FIELDS.every((field) => module.stamp[field] === stat[field])
	}

	/** Reads one module on the thread pool. A failure is left for `load`, which reports it. */
	async fetch(id) {
		try {
			const stat = await statAsync(id)
			return { stat, bytes: this.isCurrent(this.known.get(id), stat) ? undefined : await readFileAsync(id) }
		} catch {
			return undefined
		}
	}

	load(id, importer, ready, progress) {
		const old = this.known.get(id)
		const early = ready.get(id)
		progress.readMs = 0
		// Taking the stamp before the read means a concurrent write can only cause an extra read later.
		const stat = early === undefined ? statOf(id) : early.stat
		if (this.isCurrent(old, stat)) return old
		const start = performance.now()
		const isRead = early !== undefined && early.bytes !== undefined
		const rawCode = isRead ? toSource(early.bytes, id, importer) : readSource(id, importer)
		if (!isRead) progress.readMs = performance.now() - start
		progress.read++
		ready.delete(id)
		// A file changed moments ago can change again within one timestamp step, so it is not trusted yet.
		const stamp = stat !== undefined && Date.now() - stat.ctimeMs > RACY_MS ? stat : undefined
		if (old !== undefined && old.rawCode === rawCode) {
			old.stamp = stamp
			return old
		}
		return this.parse(id, rawCode, stamp, progress)
	}

	parse(id, rawCode, stamp, progress) {
		progress.scanned++
		const directives = scanImports(rawCode, id)
		const module = { stamp, rawCode, directives, directory: undefined, targets: undefined, code: undefined }
		this.known.set(id, module)
		return module
	}
}

const resolveImportsSync = (file, code, remappings, libs) => {
	checkEntry(file, code)
	const options = normalizeOptions(remappings, libs)
	const lookup = new Lookup(options.remappings, options.libs)
	const directory = directoryOf(file)
	return scanImports(code, file).map(({ original, specifier }) => {
		const absolute = lookup.resolve(directory, specifier, file)
		return { original, absolute, updated: absolute }
	})
}

const moduleFactorySync = (file, code, remappings, libs) => new Session({ remappings, libs }).moduleFactory(file, code)

module.exports = {
	ResolutionError,
	Session,
	scanImports,
	resolveImportsSync,
	moduleFactorySync,
	resolveImportsJs: async (file, code, remappings, libs) => resolveImportsSync(file, code, remappings, libs),
	moduleFactoryJs: async (file, code, remappings, libs) =>
		new Session({ remappings, libs }).moduleFactoryAsync(file, code),
}
