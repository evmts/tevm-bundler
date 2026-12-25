// The same resolver in plain JavaScript: the fallback for hosts that cannot load an addon, and the
// control that shows what the addon is worth. Behaviour matches native/src, including messages.
'use strict'

const { constants, closeSync, fstatSync, openSync, readFileSync, readlinkSync } = require('node:fs')

const TOKEN =
	/\/\/[^\n\r\v\f\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n\r\v\f]|\\\r\n|\\[\s\S])*"|'(?:[^'\\\n\r\v\f]|\\\r\n|\\[\s\S])*'|[{}]|(?<![\w$])import(?![\w$])|\/\*|["']/g
const BLANK = /(?:[ \t\n\r\v\f]|\/\/[^\n\r\v\f\u2028\u2029]*|\/\*[\s\S]*?\*\/)*/y
const WORD = /[A-Za-z_$][\w$]*/y
const STRING = /"(?:[^"\\\n\r\v\f]|\\\r\n|\\[\s\S])*"|'(?:[^'\\\n\r\v\f]|\\\r\n|\\[\s\S])*'/y
const ESCAPE = /\\(?:\r\n|[\r\nnrt\\'"]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|[\s\S]?)/g

class ScanError extends Error {
	constructor(text, offset) {
		super(text)
		this.offset = offset
	}
}

const MALFORMED = 'malformed import directive'
const BAD_ESCAPE = 'invalid escape sequence in import path'

const match = (pattern, code, at) => {
	pattern.lastIndex = at
	return pattern.test(code) ? pattern.lastIndex : -1
}

const skipBlank = (code, at) => {
	const next = match(BLANK, code, at)
	if (code.startsWith('/*', next)) throw new ScanError('unterminated comment', next)
	return next
}

const word = (code, at, keyword) => {
	const end = match(WORD, code, at)
	if (end < 0 || (keyword && code.slice(at, end) !== keyword)) throw new ScanError(MALFORMED, at)
	return skipBlank(code, end)
}

const decode = (code, start, end) => {
	const raw = code.slice(start, end)
	if (!raw.includes('\\')) return raw
	const bytes = []
	let from = 0
	const fail = (offset) => {
		throw new ScanError(BAD_ESCAPE, start + offset)
	}
	for (const { 0: text, index } of raw.matchAll(ESCAPE)) {
		bytes.push(Buffer.from(raw.slice(from, index)))
		from = index + text.length
		const kind = text[1]
		if (kind === '\n' || kind === '\r') continue
		if (kind === 'x' && text.length === 4) bytes.push(Buffer.from([Number.parseInt(text.slice(2), 16)]))
		else if (kind === 'u' && text.length === 6 && !/^\\u[dD][89a-fA-F]/.test(text)) {
			bytes.push(Buffer.from(String.fromCharCode(Number.parseInt(text.slice(2), 16))))
		} else if ('nrt\\\'"'.includes(kind || '?')) {
			bytes.push(Buffer.from({ n: '\n', r: '\r', t: '\t' }[kind] ?? kind))
		} else fail(index)
	}
	bytes.push(Buffer.from(raw.slice(from)))
	const path = Buffer.concat(bytes)
	const text = path.toString()
	if (!Buffer.from(text).equals(path)) fail(0)
	return text
}

const directive = (code, keyword) => {
	let at = skipBlank(code, keyword)
	let alias = true
	if (code[at] === '*') {
		alias = false
		at = word(code, skipBlank(code, at + 1), 'as')
		at = word(code, word(code, at), 'from')
	} else if (code[at] === '{') {
		alias = false
		for (;;) {
			at = word(code, skipBlank(code, at + 1))
			if (match(WORD, code, at) >= 0) at = word(code, word(code, at, 'as'))
			if (code[at] === '}') break
			if (code[at] !== ',') throw new ScanError(MALFORMED, at)
		}
		at = word(code, skipBlank(code, at + 1), 'from')
	}
	const quote = code[at]
	if (quote !== '"' && quote !== "'") throw new ScanError(MALFORMED, at)
	const start = at
	const end = match(STRING, code, at)
	if (end < 0) throw new ScanError('unterminated string literal', at)
	const path = decode(code, start + 1, end - 1)
	if (path === '') throw new ScanError(MALFORMED, start)
	at = skipBlank(code, end)
	if (alias && code[at] !== ';') at = word(code, word(code, at, 'as'))
	if (code[at] !== ';') throw new ScanError(MALFORMED, at)
	return { start, end, path, next: at + 1 }
}

const scan = (code) => {
	const found = []
	const opened = []
	TOKEN.lastIndex = 0
	for (let token = TOKEN.exec(code); token; token = TOKEN.exec(code)) {
		const text = token[0]
		if (text === '{') opened.push(token.index)
		else if (text === '}') {
			if (opened.pop() === undefined) throw new ScanError('unmatched `}`', token.index)
		} else if (text === 'import') {
			if (opened.length > 0) continue
			const next = TOKEN.lastIndex
			const item = directive(code, next)
			found.push(item)
			TOKEN.lastIndex = item.next
		} else if (text === '/*') throw new ScanError('unterminated comment', token.index)
		else if (text === '"' || text === "'") throw new ScanError('unterminated string literal', token.index)
	}
	if (opened.length > 0) throw new ScanError('unclosed `{`', opened[0])
	return found
}

const literal = (path, quote) => {
	let out = ''
	for (const byte of Buffer.from(path)) {
		const char = String.fromCharCode(byte)
		if (char === '\\' || char === quote) out += `\\${char}`
		else out += byte >= 0x20 && byte <= 0x7e ? char : `\\x${byte.toString(16).padStart(2, '0')}`
	}
	return out
}

const rewrite = (code, imports, targets) => {
	let out = ''
	let from = 0
	for (const [n, { start, end }] of imports.entries()) {
		out += code.slice(from, start + 1) + literal(targets[n], code[start])
		from = end - 1
	}
	return out + code.slice(from)
}

const normalize = (base, path) => {
	const parts = []
	for (const part of (path.startsWith('/') ? path : `${base}/${path}`).split('/')) {
		if (part === '..') parts.pop()
		else if (part !== '' && part !== '.') parts.push(part)
	}
	return `/${parts.join('/')}`
}

const directory = (path) => path.slice(0, Math.max(path.lastIndexOf('/'), 0))
const REASONS = {
	ENOENT: 'file not found',
	EACCES: 'permission denied',
	ENOTDIR: 'a parent of this path is not a directory',
	EISDIR: 'not a regular file',
	ELOOP: 'too many symbolic links',
	EILSEQ: 'not valid UTF-8',
}
const isAbsent = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR'
const failed = (code) => Object.assign(new Error(code), { code })
const reason = (error) => REASONS[error.code] ?? `system error ${Math.abs(error.errno)}`

const readSource = (path, follow) => {
	const flags = constants.O_RDONLY | constants.O_NONBLOCK | (follow ? 0 : constants.O_NOFOLLOW)
	const file = openSync(path, flags)
	try {
		if (!fstatSync(file).isFile()) throw failed('EISDIR')
		const bytes = readFileSync(file)
		const text = bytes.toString('utf8')
		if (text.includes('\ufffd') && !Buffer.from(text).equals(bytes)) throw failed('EILSEQ')
		return text
	} finally {
		closeSync(file)
	}
}

class Walk {
	constructor(remappings, libs) {
		this.cwd = process.cwd()
		this.remappings = [...remappings].sort(([a], [b]) => Buffer.byteLength(b) - Buffer.byteLength(a))
		this.libs = libs
		this.links = new Map()
		this.dirs = new Map()
		this.index = new Map()
		this.modules = []
	}

	intern(id, raw, from) {
		const known = this.index.get(id)
		if (known !== undefined) return known
		this.index.set(id, this.modules.length)
		return this.modules.push({ id, raw, from, imports: [], targets: [] }) - 1
	}

	link(path) {
		let answer = this.links.get(path)
		if (answer === undefined) {
			try {
				answer = { target: readlinkSync(path) }
			} catch (error) {
				answer = error.code === 'EINVAL' ? {} : { error }
			}
			this.links.set(path, answer)
		}
		if (answer.error) throw answer.error
		return answer.target
	}

	real(path) {
		let out = []
		const todo = path.split('/').reverse()
		let followed = 0
		while (todo.length > 0) {
			const part = todo.pop()
			if (part === '' || part === '.') continue
			if (part === '..') {
				out.pop()
				continue
			}
			const target = this.link(`/${[...out, part].join('/')}`)
			if (target === undefined) out.push(part)
			else {
				if (++followed > 40) throw failed('ELOOP')
				if (target.startsWith('/')) out = []
				todo.push(...target.split('/').reverse())
			}
		}
		return `/${out.join('/')}`
	}

	realDir(path) {
		let answer = this.dirs.get(path)
		if (answer === undefined) {
			try {
				answer = { path: this.real(path) }
			} catch (error) {
				answer = { error }
			}
			this.dirs.set(path, answer)
		}
		if (answer.error) throw answer.error
		return answer.path
	}

	probe(path, from) {
		try {
			const leaf = path.slice(path.lastIndexOf('/') + 1)
			let real =
				leaf === '' || leaf === '.' || leaf === '..'
					? this.real(path)
					: `${this.realDir(directory(path)).replace(/\/$/, '')}/${leaf}`
			for (let pass = 0; pass < 2; pass++) {
				const known = this.index.get(real)
				if (known !== undefined) return known
				try {
					return this.intern(real, readSource(real, false), from)
				} catch (error) {
					if (error.code !== 'ELOOP') throw error
					real = this.real(real)
				}
			}
		} catch (error) {
			if (isAbsent(error)) return undefined
			throw error
		}
		throw failed('ELOOP')
	}

	nodeModules(dir, path, from) {
		for (let at = dir.replace(/\/+$/, ''); ; at = directory(at)) {
			const packages = `${at}/node_modules`
			let exists = true
			try {
				this.realDir(packages)
			} catch {
				exists = false
			}
			const found = exists ? this.probe(`${packages}/${path}`, from) : undefined
			if (found !== undefined || at === '') return found
		}
	}

	confine(root, path) {
		let realRoot
		try {
			realRoot = this.realDir(root)
		} catch (error) {
			if (error.code === 'ENOENT') return true
			throw error
		}
		for (let at = path; at.length > root.length; at = directory(at)) {
			try {
				this.link(at)
			} catch (error) {
				if (error.code === 'ENOENT') continue
			}
			const real = this.real(at)
			return real === realRoot || real.startsWith(realRoot.endsWith('/') ? realRoot : `${realRoot}/`)
		}
		return true
	}

	resolve(importer, path, from) {
		if (path.includes('\0')) throw Object.assign(failed('EINVAL'), { errno: -22 })
		if (/^\.\.?(?:\/|$)/.test(path)) return this.intern(normalize(importer, path), undefined, from)
		const mapping = this.remappings.find(([prefix]) => path.startsWith(prefix))
		if (mapping) {
			const rest = path.slice(mapping[0].length).replace(/^[/\\]+/, '')
			let depth = 0
			for (const part of rest.split('/')) {
				if (part === '..' && --depth < 0) throw failed('ESCAPE')
				if (part !== '..' && part !== '.' && part !== '') depth++
			}
			const root = normalize(this.cwd, mapping[1])
			const target = normalize(root, rest)
			if (!this.index.has(target) && !this.confine(root, target)) throw failed('ESCAPE')
			return this.intern(target, undefined, from)
		}
		let found = path.startsWith('/') ? this.probe(path, from) : this.nodeModules(importer, path, from)
		if (path.startsWith('/')) {
			if (found === undefined) throw failed('MISSING')
			return found
		}
		for (const lib of this.libs) {
			if (found !== undefined) break
			const base = (lib.startsWith('/') ? lib : `${this.cwd}/${lib}`).replace(/\/+$/, '')
			found = this.probe(`${base}/${path}`, from) ?? this.nodeModules(base, path, from)
		}
		if (found === undefined) throw failed('MISSING')
		return found
	}

	fail(module, offset, message) {
		const before = module.raw.slice(0, offset)
		const line = before.split('\n').length
		const column = [...before.slice(before.lastIndexOf('\n') + 1)].length + 1
		return Object.assign(new Error(`${message}\n    at ${module.id}:${line}:${column}`), {
			code: 'ERR_SOLIDITY_IMPORT',
			path: module.id,
			line,
			column,
		})
	}

	visit(at) {
		const module = this.modules[at]
		if (module.raw === undefined) {
			try {
				module.raw = readSource(module.id, true)
			} catch (error) {
				const importer = this.modules[module.from[0]]
				throw this.fail(importer, importer.imports[module.from[1]].start, `Cannot read ${module.id}: ${reason(error)}`)
			}
		}
		try {
			module.imports = scan(module.raw)
		} catch (error) {
			if (!(error instanceof ScanError)) throw error
			throw this.fail(module, error.offset, `Cannot scan Solidity source: ${error.message}`)
		}
		const importer = normalize(this.cwd, `${module.id}/..`)
		for (const [n, { path, start }] of module.imports.entries()) {
			try {
				module.targets.push(this.resolve(importer, path, [at, n]))
			} catch (error) {
				const name = JSON.stringify(path)
				const messages = {
					ESCAPE: `Import ${name} leaves its remapping target`,
					MISSING: `Cannot find import ${name} in node_modules or in ${this.libs.length} lib path(s)`,
				}
				throw this.fail(module, start, messages[error.code] ?? `Cannot resolve import ${name}: ${reason(error)}`)
			}
		}
	}
}

const isText = (value) => typeof value === 'string'
const begin = (filePath, code, remappings, libs) => {
	const pairs = remappings ?? []
	const paths = libs ?? []
	const isPair = (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isText)
	if (
		![filePath, code].every(isText) ||
		!Array.isArray(pairs) ||
		!pairs.every(isPair) ||
		!Array.isArray(paths) ||
		!paths.every(isText)
	) {
		throw Object.assign(
			new TypeError('Expected (filePath: string, code: string, remappings?: [string, string][], libs?: string[])'),
			{ code: 'ERR_INVALID_ARG_TYPE' },
		)
	}
	const walk = new Walk(pairs, paths)
	walk.intern(filePath, code)
	return walk
}

const moduleFactorySync = (filePath, code, remappings, libs) => {
	const walk = begin(filePath, code, remappings, libs)
	const { modules } = walk
	for (let at = 0; at < modules.length; at++) walk.visit(at)
	const graph = {}
	for (const { id, raw, imports, targets } of modules) {
		const importedIds = targets.map((target) => modules[target].id)
		graph[id] = { id, code: imports.length > 0 ? rewrite(raw, imports, importedIds) : raw, rawCode: raw, importedIds }
	}
	return graph
}

const resolveImportsSync = (filePath, code, remappings, libs) => {
	const walk = begin(filePath, code, remappings, libs)
	walk.visit(0)
	const [{ raw, imports, targets }] = walk.modules
	return imports.map(({ start, end }, n) => {
		const absolute = walk.modules[targets[n]].id
		return { original: raw.slice(start + 1, end - 1), absolute, updated: absolute }
	})
}

module.exports = {
	moduleFactorySync,
	resolveImportsSync,
	// These run on the calling thread. Only the addon can leave the event loop free.
	moduleFactoryJs: async (...args) => moduleFactorySync(...args),
	resolveImportsJs: async (...args) => resolveImportsSync(...args),
}
