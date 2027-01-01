/**
 * The same graph as native/solgraph.c, written independently in plain JavaScript.
 *
 * It has three jobs: the fallback on hosts where the addon cannot load, the oracle that the native engine
 * is compared with byte for byte, and the honest measure of how far the algorithm goes without native code.
 */
import { createHash, hash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { Snapshot } from './snapshot.mjs'

const sha256 = hash
	? (/** @type {Buffer} */ data) => /** @type {Buffer} */ (/** @type {any} */ (hash)('sha256', data, 'buffer'))
	: (/** @type {Buffer} */ data) => createHash('sha256').update(data).digest()
const PATH_CAP = 4096
const OPEN = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY
export const REASONS = /** @type {const} */ ([
	'',
	'unresolved',
	'unreadable',
	'escape',
	'statement',
	'specifier',
	'entry',
])

const [LF, CR, QUOTE, DOLLAR, APOSTROPHE, STAR, SLASH, SEMICOLON] = [10, 13, 34, 36, 39, 42, 47, 59]
const [BACKSLASH, UNDERSCORE, OPEN_BRACE, CLOSE_BRACE] = [92, 95, 123, 125]
const WORD = new Uint8Array(256)
for (let c = 0; c < 256; c++) WORD[c] = /[A-Za-z0-9_$]/.test(String.fromCharCode(c)) ? 1 : 0
WORD[DOLLAR] = WORD[UNDERSCORE] = 1

/** Offset past the comment or string that starts at `i`, or `i` if neither does. @param {Buffer} s @param {number} i */
const skip = (s, i) => {
	const c = s[i]
	const n = s.length
	if (c === QUOTE || c === APOSTROPHE) {
		for (let j = i + 1; j < n; j++) {
			if (s[j] === BACKSLASH) j += s[j + 1] === CR && s[j + 2] === LF ? 2 : 1
			else if (s[j] === c) return j + 1
			else if (s[j] === LF || s[j] === CR) return j
		}
		return n
	}
	if (c !== SLASH) return i
	if (s[i + 1] === STAR) {
		const end = s.indexOf('*/', i + 2, 'latin1')
		return end === -1 ? n : end + 2
	}
	if (s[i + 1] !== SLASH) return i
	let j = i + 2
	while (j < n && s[j] !== LF && s[j] !== CR) j++
	return j
}

/** Decodes a Solidity string literal body, or returns undefined for an escape solc rejects. @param {Buffer} raw */
const decode = (raw) => {
	if (!raw.includes(BACKSLASH)) return raw.toString('utf8')
	/** @type {Buffer[]} */
	const parts = []
	const text = raw.toString('latin1')
	const token = /\\(?:(\r\n|[\r\n])|x([\da-fA-F]{2})|u([\da-fA-F]{4})|([nrt\\'"]))|([^\\]+)/gy
	let at = 0
	for (let m = token.exec(text); m; m = token.exec(text)) {
		at = token.lastIndex
		if (m[2] !== undefined) parts.push(Buffer.from(m[2], 'hex'))
		else if (m[3] !== undefined) {
			const code = Number.parseInt(m[3], 16)
			const surrogate = code >= 0xd800 && code <= 0xdfff
			// solc encodes each \u escape on its own, so half of a surrogate pair stays three bytes.
			parts.push(
				surrogate
					? Buffer.from([0xed, 0x80 | ((code >> 6) & 63), 0x80 | (code & 63)])
					: Buffer.from(m[0] && String.fromCharCode(code)),
			)
		} else if (m[4])
			parts.push(Buffer.from(/** @type {Record<string, string>} */ ({ n: '\n', r: '\r', t: '\t' })[m[4]] ?? m[4]))
		else if (m[5]) parts.push(Buffer.from(m[5], 'latin1'))
	}
	return at === text.length ? Buffer.concat(parts).toString('utf8') : undefined
}

/**
 * @typedef {{ at: number, spec: string, bad: number }} Import
 * @param {Buffer} s
 * @returns {Import[]} Imports in source order. `bad` is an index into REASONS.
 */
export const scanImports = (s) => {
	/** @type {Import[]} */
	const imports = []
	const n = s.length
	let depth = 0
	for (let i = 0; i < n; ) {
		const c = /** @type {number} */ (s[i])
		if (c === OPEN_BRACE) depth++
		else if (c === CLOSE_BRACE) depth -= depth > 0 ? 1 : 0
		else if (c === QUOTE || c === APOSTROPHE || c === SLASH) {
			const next = skip(s, i)
			i = next === i ? i + 1 : next
			continue
		} else if (depth === 0 && WORD[c]) {
			const start = i
			while (i < n && WORD[/** @type {number} */ (s[i])]) i++
			if (i - start !== 6 || s.toString('latin1', start, i) !== 'import') continue
			/** @type {Import} */
			const found = { at: start, spec: '', bad: 4 }
			while (i < n && s[i] !== SEMICOLON) {
				if (s[i] !== QUOTE && s[i] !== APOSTROPHE) {
					const next = skip(s, i)
					i = next === i ? i + 1 : next
					continue
				}
				const end = skip(s, i)
				found.at = i
				if (end - i >= 2 && s[end - 1] === s[i]) {
					const spec = decode(s.subarray(i + 1, end - 1))
					found.spec = spec ?? ''
					found.bad = !spec || spec.includes('\0') || Buffer.byteLength(spec) > PATH_CAP ? 5 : 0
				}
				i = end
				break
			}
			imports.push(found)
			continue
		}
		i++
	}
	return imports
}

/** Joins and normalizes POSIX paths. `..` above the root stays at the root. @param {string} base @param {string} rel */
const join = (base, rel) => {
	const out = base.split('/').filter(Boolean)
	for (const part of rel.split('/')) {
		if (part === '..') out.pop()
		else if (part && part !== '.') out.push(part)
	}
	return `/${out.join('/')}`
}
const parent = (/** @type {string} */ p) => p.slice(0, p.lastIndexOf('/')) || '/'
const inside = (/** @type {string} */ p, /** @type {string} */ root) =>
	p === root || root === '/' || p.startsWith(`${root}/`)
const slashed = (/** @type {string} */ p) => p.replaceAll('\\', '/')
const errno = (/** @type {any} */ e) => -e.errno

/**
 * @typedef {{ path: string, loaded: boolean, err: number, racy: boolean, sig: string, content: Buffer, digest: Buffer,
 *   complete: boolean, imports: Import[], targets: (GraphFile | number)[] | undefined, seen: number, lexical: boolean,
 *   changed: number, sealed: number, order: number, low: number, scc: number, onStack: boolean }} GraphFile
 */
const NONE = Buffer.alloc(32)

export class ReferenceEngine {
	/** @type {Map<string, GraphFile>} */
	#files = new Map()
	/** @type {Map<string, number>} */
	#types = new Map()
	/** @type {Map<string, string | number>} */
	#reals = new Map()
	#gen = 0
	#reads = 0
	#bytes = 0

	/** @param {import('./index.mjs').EngineConfig} config */
	constructor(config) {
		this.config = config
		// Stable: the first of two identical prefixes wins.
		this.remappings = [...config.remappings].sort((a, b) => Buffer.byteLength(b[0]) - Buffer.byteLength(a[0]))
	}

	/** @param {readonly string[]} entries @returns {Snapshot} */
	refresh(entries) {
		this.#gen++
		this.#reads = this.#bytes = 0
		this.#types.clear()
		this.#reals.clear()
		/** @type {GraphFile[]} */
		const roots = []
		/** @type {GraphFile[]} */
		const seen = []
		const visit = (/** @type {GraphFile} */ file) => {
			if (file.seen === this.#gen) return false
			file.seen = this.#gen
			seen.push(file)
			return true
		}
		const enter = (/** @type {string} */ path) => {
			const file = this.#intern(path)
			if (visit(file)) roots.push(file)
		}
		for (const entry of entries) {
			const path = join('/', entry)
			if (this.#type(path) === 2) this.#walk(path, enter)
			else enter(path)
		}
		// `seen` grows while it is iterated, which makes this a breadth-first walk.
		for (const file of seen) {
			this.#load(file)
			if (!file.loaded) continue
			if (file.targets && file.lexical) {
				for (const t of file.targets) if (typeof t !== 'number') visit(t)
				continue
			}
			file.lexical = true
			const targets = file.imports.map((item) => {
				const target = item.bad || this.#resolve(file, item.spec)
				return typeof target === 'number' ? target : this.#intern(target)
			})
			if (!file.targets || targets.some((t, i) => t !== file.targets?.[i])) file.changed = this.#gen
			file.targets = targets
			for (const t of targets) if (typeof t !== 'number') visit(t)
		}
		let changed = 0
		let sealed = Number.POSITIVE_INFINITY
		for (const file of seen) {
			changed = Math.max(changed, file.changed)
			sealed = Math.min(sealed, file.sealed)
		}
		if (changed > sealed || !sealed) this.#digest(seen)
		return this.#snapshot(roots, seen, changed)
	}

	/** @param {string} path @returns {GraphFile} */
	#intern(path) {
		let file = this.#files.get(path)
		if (!file) {
			// biome-ignore format: one record
			file = { path, loaded: false, err: 0, racy: true, sig: '', content: NONE, digest: NONE, complete: false, imports: [], targets: undefined, seen: 0, lexical: false, changed: 0, sealed: 0, order: 0, low: 0, scc: 0, onStack: false }
			this.#files.set(path, file)
		}
		return file
	}

	/** @param {string} top @param {(path: string) => void} enter */
	#walk(top, enter) {
		const dirs = [top]
		for (let dir = dirs.pop(); dir !== undefined; dir = dirs.pop()) {
			let items
			try {
				items = readdirSync(dir, { withFileTypes: true })
			} catch {
				continue
			}
			for (const item of items) {
				if (item.name.startsWith('.')) continue
				const path = `${dir === '/' ? '' : dir}/${item.name}`
				if (item.isDirectory()) {
					if (item.name !== 'node_modules') dirs.push(path)
				} else if (
					item.name.length > 4 &&
					item.name.endsWith('.sol') &&
					(item.isFile() || (item.isSymbolicLink() && this.#type(path) === 1))
				) {
					enter(path)
				}
			}
		}
	}

	/** @param {GraphFile} file */
	#load(file) {
		const lose = (/** @type {number} */ err) => {
			if (file.loaded || file.err !== err || !file.changed) file.changed = this.#gen
			file.loaded = false
			file.err = err
		}
		const sigOf = (/** @type {import('node:fs').BigIntStats} */ s) =>
			`${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
		if (file.loaded && !file.racy) {
			const stat = statSync(file.path, { bigint: true, throwIfNoEntry: false })
			if (stat && sigOf(stat) === file.sig) return
		}
		const now = BigInt(Date.now()) * 1_000_000n
		let data
		let stat
		try {
			const fd = openSync(file.path, OPEN)
			try {
				stat = fstatSync(fd, { bigint: true })
				if (!stat.isFile()) return lose(stat.isDirectory() ? 21 : 22)
				data = readFileSync(fd)
				file.sig = sigOf(stat)
				const tick = stat.ctimeNs % 1_000_000_000n ? 50_000_000n : 2_000_000_000n
				file.racy =
					BigInt(data.length) !== stat.size ||
					sigOf(fstatSync(fd, { bigint: true })) !== file.sig ||
					[stat.mtimeNs, stat.ctimeNs].some((time) => now - time < tick)
			} finally {
				closeSync(fd)
			}
		} catch (e) {
			return lose(errno(e))
		}
		this.#reads++
		this.#bytes += data.length
		const content = sha256(data)
		if (file.loaded && content.equals(file.content)) return
		file.content = content
		file.imports = scanImports(data)
		file.targets = undefined
		file.loaded = true
		file.err = 0
		file.changed = this.#gen
	}

	/** 1 for a regular file, 2 for a directory, 3 for anything else. @param {string} path */
	#type(path) {
		let type = this.#types.get(path)
		if (type === undefined) {
			type = 3
			try {
				const stat = Buffer.byteLength(path) > PATH_CAP ? undefined : statSync(path, { throwIfNoEntry: false })
				type = stat?.isFile() ? 1 : stat?.isDirectory() ? 2 : 3
			} catch {}
			this.#types.set(path, type)
		}
		return type
	}

	/** The canonical path, or an errno. @param {string} path @param {number} [budget] @returns {string | number} */
	#real(path, budget = 40) {
		let out = ''
		for (const part of path.split('/')) {
			if (!part || part === '.') continue
			if (part === '..') {
				out = out.slice(0, Math.max(0, out.lastIndexOf('/')))
				continue
			}
			const at = `${out}/${part}`
			let found = this.#reals.get(at)
			if (found === undefined) {
				try {
					const link = readlinkSync(at)
					found = budget ? this.#real(link.startsWith('/') ? link : `${out}/${link}`, budget - 1) : 40
				} catch (e) {
					found = errno(e) === 22 ? at : errno(e)
				}
				this.#reals.set(at, found)
			}
			if (typeof found === 'number') return found
			out = found === '/' ? '' : found
		}
		return out || '/'
	}

	/** Whether the existing part of `path` leaves `root` through a symlink. @param {string} root @param {string} path */
	#escapes(root, path) {
		const base = this.#real(root)
		if (typeof base === 'number') return base !== 2
		for (let at = path; at.length > root.length; at = parent(at)) {
			const real = this.#real(at)
			if (typeof real === 'string') return !inside(real, base)
			if (real !== 2) return true
			try {
				readlinkSync(at)
				return true
			} catch {}
		}
		return false
	}

	/** @param {string} dir @param {string} spec */
	#inNodeModules(dir, spec) {
		for (let at = dir; ; at = parent(at)) {
			const modules = `${at === '/' ? '' : at}/node_modules`
			if (this.#type(modules) === 2 && this.#type(`${modules}/${spec}`) === 1) return `${modules}/${spec}`
			if (at === '/') return undefined
		}
	}

	/** @param {GraphFile} importer @param {string} spec @returns {string | number} An absolute path or an index into REASONS */
	#resolve(importer, spec) {
		const js = this.config.semantics === 'resolutions'
		const dir = parent(importer.path)
		const fit = (/** @type {string} */ path) => (Buffer.byteLength(path) > PATH_CAP ? 5 : path)
		if (!js && /^\.\.?(?:\/|$)/.test(spec)) return fit(join(dir, spec))
		for (const [prefix, target] of this.remappings) {
			if (!spec.startsWith(prefix)) continue
			const rest = spec.slice(prefix.length)
			if (js) {
				const root = join('/', slashed(target))
				const path = join('/', slashed(target + rest))
				const directory = /[\\/]$/.test(target) || /^[\\/]/.test(rest)
				return inside(path, root) || (!directory && path.startsWith(root)) ? fit(path) : 3
			}
			const root = join('/', target)
			const suffix = rest.replace(/^[\\/]+/, '')
			let depth = 0
			for (const part of suffix.split('/')) {
				if (part === '..') depth--
				else if (part && part !== '.') depth++
				if (depth < 0) return 3
			}
			const path = fit(join(root, suffix))
			if (typeof path === 'string') {
				importer.lexical = false
				if (this.#escapes(root, path)) return 3
			}
			return path
		}
		if (js && spec.startsWith('.')) return fit(join(dir, slashed(spec)))
		importer.lexical = false
		/** @type {string | undefined} */
		let found
		if (spec.startsWith('/')) found = this.#type(spec) === 1 ? spec : undefined
		else {
			found = this.#inNodeModules(dir, spec)
			for (const lib of this.config.libs) {
				if (found) break
				if (this.#type(`${lib}/${spec}`) === 1) found = `${lib}/${spec}`
				else if (!js) found = this.#inNodeModules(lib, spec)
			}
		}
		if (!found) return 1
		const path = js ? join('/', slashed(found)) : this.#real(found)
		return typeof path === 'number' ? 1 : fit(path)
	}

	/** @param {string} path */
	#relative(path) {
		let base = this.config.root
		let up = ''
		while (!inside(path, base)) {
			base = parent(base)
			up += '../'
		}
		return up + (path === base ? '' : path.slice(base === '/' ? 1 : base.length + 1))
	}

	/** Tarjan's algorithm with an explicit stack. Components are sealed children first. @param {GraphFile[]} seen */
	#digest(seen) {
		for (const file of seen) {
			file.order = 0
			file.scc = -1
		}
		let clock = 0
		/** @type {GraphFile[]} */
		const stack = []
		for (const root of seen) {
			if (root.order) continue
			/** @type {{ file: GraphFile, next: number }[]} */
			const frames = [{ file: root, next: 0 }]
			for (let top = frames.at(-1); top; top = frames.at(-1)) {
				const { file } = top
				if (!file.order) {
					file.order = file.low = ++clock
					file.onStack = true
					stack.push(file)
				}
				const targets = file.loaded ? (file.targets ?? []) : []
				let down
				while (top.next < targets.length && !down) {
					const t = /** @type {GraphFile | number} */ (targets[top.next++])
					if (typeof t === 'number') continue
					if (!t.order) down = t
					else if (t.onStack) file.low = Math.min(file.low, t.order)
				}
				if (down) {
					frames.push({ file: down, next: 0 })
					continue
				}
				frames.pop()
				if (file.low === file.order) this.#seal(stack.splice(stack.lastIndexOf(file)))
				const up = frames.at(-1)?.file
				if (up) up.low = Math.min(up.low, file.low)
			}
		}
	}

	/** @param {GraphFile[]} members */
	#seal(members) {
		const id = /** @type {GraphFile} */ (members[0]).order
		for (const file of members) {
			file.scc = id
			file.onStack = false
		}
		if (members.length > 1) {
			const keys = new Map(members.map((file) => [file, Buffer.from(file.path)]))
			const key = (/** @type {GraphFile} */ file) => /** @type {Buffer} */ (keys.get(file))
			members.sort((a, b) => Buffer.compare(key(a), key(b)))
		}
		/** @type {Buffer[]} */
		const parts = []
		const putU32 = (/** @type {number} */ n) => {
			const b = Buffer.alloc(4)
			b.writeUInt32LE(n)
			parts.push(b)
		}
		const putText = (/** @type {string} */ text) => {
			const b = Buffer.from(text)
			putU32(b.length)
			parts.push(b)
		}
		putText('solgraph closure v1')
		putU32(members.length)
		let complete = true
		for (const file of members) {
			putText(this.#relative(file.path))
			parts.push(file.content)
			putU32(file.imports.length)
			complete &&= file.loaded
			for (const t of file.targets ?? []) {
				if (!complete) break
				if (typeof t === 'number') {
					complete = false
					break
				}
				const external = t.scc !== id
				parts.push(Buffer.from([external ? 1 : 0]))
				putText(this.#relative(t.path))
				if (external) {
					complete = t.complete
					parts.push(t.digest)
				}
			}
		}
		const whole = complete ? sha256(Buffer.concat(parts)) : NONE
		for (const file of members) {
			file.complete = complete
			file.sealed = this.#gen
			file.digest = whole
			if (complete && members.length > 1) {
				parts.length = 0
				parts.push(whole)
				putText(this.#relative(file.path))
				file.digest = sha256(Buffer.concat(parts))
			}
		}
	}

	/** @param {GraphFile[]} roots @param {GraphFile[]} seen @param {number} changed */
	#snapshot(roots, seen, changed) {
		/** @type {import('./snapshot.mjs').RawProblem[]} */
		const problems = []
		for (const file of roots) {
			if (!file.loaded)
				problems.push({
					importer: file.path,
					at: 0,
					reason: 'entry',
					errno: file.err,
					target: undefined,
					specifier: '',
				})
		}
		const index = new Map(seen.map((file, i) => [file, i]))
		const digests = seen.map((file) => (file.complete ? file.digest : undefined))
		const contents = seen.map((file) => (file.loaded ? file.content : undefined))
		for (const file of seen) {
			if (!file.loaded) continue
			file.targets?.forEach((t, i) => {
				const { at, spec } = /** @type {Import} */ (file.imports[i])
				const problem = { importer: file.path, at, errno: 0, specifier: spec }
				if (typeof t === 'number')
					problems.push({ ...problem, reason: /** @type {any} */ (REASONS)[t], target: undefined })
				else if (!t.loaded) problems.push({ ...problem, reason: 'unreadable', errno: t.err, target: t.path })
			})
		}
		return new Snapshot({
			path: (i) => /** @type {GraphFile} */ (seen[i]).path,
			entries: roots.map((file) => /** @type {number} */ (index.get(file))),
			edges: (i) => {
				const file = /** @type {GraphFile} */ (seen[i])
				const targets = file.loaded ? (file.targets ?? []) : []
				return targets.flatMap((t) => (typeof t === 'number' ? [] : [/** @type {number} */ (index.get(t))]))
			},
			digest: (i) => digests[i],
			content: (i) => contents[i],
			problems,
			root: this.config.root,
			generation: this.#gen,
			changed,
			stats: { files: seen.length, reads: this.#reads, bytes: this.#bytes, workers: 1 },
		})
	}
}
