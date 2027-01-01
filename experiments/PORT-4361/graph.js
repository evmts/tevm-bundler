'use strict'
// Reference semantics of `@tevm/resolutions` in plain JavaScript: no `effect`, no native code.
// It serves every platform without a native core and every input the native core declines, and
// it is the only place that creates errors, so both backends fail in the same way.
const { readFileSync, statSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')

const taggedError = (tag, message, cause) => {
	const error = new Error(message, cause === undefined ? undefined : { cause })
	error.name = tag
	return Object.assign(error, { _tag: tag })
}

const COMMENT = String.raw`\/\/[^\n\r]*|\/\*[^]*?(?:\*\/|$)`
const literal = (quote) => {
	const plain = String.raw`[^${quote}\\\n\r]*`
	return String.raw`${quote}${plain}(?:\\(?:\r\n|[^]|$)${plain})*${quote}?`
}
const STRING = `${literal('"')}|${literal("'")}`
const TOKEN = new RegExp(String.raw`${COMMENT}|${STRING}|(?<![\w$])import(?![\w$])`, 'g')
const PATH_OR_END = new RegExp(`${COMMENT}|;|${STRING}`, 'g')
const PRAGMAS = [
	/pragma\s+solidity\s+(?:[\^~]|[<>]=?)?\s*\d+\.\d+\.\d+\s*;/,
	/pragma\s+solidity\s+>=?\d+\.\d+\.\d+\s*<\s*\d+\.\d+\.\d+\s*;/,
]
const CONTINUATION = /\\(?:\r\n|[\r\n])/g

const decodePath = (raw) => {
	if (!raw.includes('\\')) return raw
	return raw
		.replace(/\\\\|\\(?:\r\n|[\r\n])/g, (match) => (match === '\\\\' ? match : ''))
		.replace(/(?:\\x[\da-fA-F]{2})+|\\u[\da-fA-F]{4}|\\[rtn\\"']/g, (match) => {
			const kind = match[1]
			if (kind === 'x') return Buffer.from(match.replaceAll('\\x', ''), 'hex').toString('utf8')
			if (kind === 'u') return String.fromCharCode(Number.parseInt(match.slice(2), 16))
			return { n: '\n', r: '\r', t: '\t' }[kind] ?? kind
		})
}

/** Imports in source order: decoded path plus the offsets of the text between the quotes. */
const scanImports = (code) => {
	const imports = []
	let limit = code.length
	// Nothing after the last `import` token can add an import, so most of a file is never scanned.
	do {
		limit = limit > 0 ? code.lastIndexOf('import', limit - 1) : -1
		if (limit === -1) return imports
	} while (/[\w$]/.test(code.charAt(limit + 6)) || /[\w$]/.test(code.charAt(limit - 1)))
	let position = 0
	while (position <= limit) {
		TOKEN.lastIndex = position
		const token = TOKEN.exec(code)
		if (!token) break
		position = TOKEN.lastIndex
		if (token[0] !== 'import') continue
		for (;;) {
			PATH_OR_END.lastIndex = position
			const part = PATH_OR_END.exec(code)
			if (!part) return imports
			position = PATH_OR_END.lastIndex
			const [text] = part
			if (text === ';') break
			if (text[0] === '/') continue
			const start = part.index + 1
			const closed = text.length > 1 && text.at(-1) === text[0]
			const end = closed ? position - 1 : position
			imports.push({ path: decodePath(code.slice(start, end)), start, end })
			break
		}
	}
	return imports
}

const escapePath = (path, quote) =>
	path.replace(/['"\\]|[^\x20-\x7e]/gu, (char) => {
		if (char === quote || char === '\\') return `\\${char}`
		if (char === '"' || char === "'") return char
		if (char.length === 2) return Array.from(Buffer.from(char), (byte) => `\\x${byte.toString(16)}`).join('')
		return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
	})

const slashes = (path) => path.replaceAll('\\', '/')

const kindOf = (path) => {
	try {
		const stat = statSync(path, { throwIfNoEntry: false })
		return stat?.isFile() ? 'file' : stat?.isDirectory() ? 'directory' : stat ? 'other' : undefined
	} catch (error) {
		return error.code === 'ENOTDIR' || error.code === 'ENOENT' ? undefined : 'other'
	}
}

const resolvePackage = (importPath, importer, libs) => {
	const basedir = dirname(importer)
	// Common case: `<ancestor>/node_modules/<path>.sol` is a file. `resolve` decides anything unusual.
	if (/^(?![\w]:|\/|\\).*\.sol$/.test(importPath)) {
		let directory = resolve(basedir)
		for (;;) {
			const candidate = join(directory, 'node_modules', importPath)
			if (kindOf(candidate) === 'file') return slashes(candidate)
			if (kindOf(dirname(candidate))) break
			const parent = dirname(directory)
			if (parent === directory) break
			directory = parent
		}
	}
	return slashes(require('resolve').sync(importPath, { basedir, paths: libs }))
}

const resolveImport = (importer, importPath, { remappings, libs, cwd }) => {
	const fail = (cause) =>
		taggedError(
			'CouldNotResolveImportError',
			`Could not resolve import ${importPath} from ${importer}. Please check your remappings and libraries.`,
			cause,
		)
	for (const [key, value] of remappings) {
		if (!importPath.startsWith(key)) continue
		const rest = importPath.slice(key.length)
		const root = slashes(resolve(cwd, slashes(`${value}`)))
		const target = slashes(resolve(cwd, slashes(`${value}${rest}`)))
		const inside = target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`)
		const isDirectory = /[\\/]$/.test(value) || /^[\\/]/.test(rest)
		if (inside || (!isDirectory && target.startsWith(root))) return { absolute: target }
		throw fail(new Error(`Import ${importPath} escapes remapping target ${value} for prefix ${key}`))
	}
	if (importPath.startsWith('.')) return { absolute: slashes(resolve(slashes(dirname(importer)), slashes(importPath))) }
	try {
		return { absolute: resolvePackage(importPath, importer, libs), isPackage: true }
	} catch (cause) {
		throw fail(cause)
	}
}

const resolveImports = (importer, code, config) => {
	const imports = scanImports(code)
	// The reference reports an empty path before it tries to resolve any other import of the file.
	if (imports.some(({ path }) => !path)) throw taggedError('ImportDoesNotExistError', 'Import does not exist')
	return imports.map((found) => ({ ...found, ...resolveImport(importer, found.path, config) }))
}

const rewrite = (code, imports) => {
	let out = ''
	let cursor = 0
	for (const { start, end, absolute } of imports) {
		out += code.slice(cursor, start) + escapePath(absolute, code[start - 1])
		// Keep physical line continuations so that later diagnostics stay on the same line.
		out += (code.slice(start, end).match(CONTINUATION) ?? []).join('')
		cursor = end
	}
	return out + code.slice(cursor)
}

const sameStamp = (a, b) =>
	a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.size === b.size && a.ino === b.ino && a.dev === b.dev

/** Same contract as the native core: validate every reachable file on every call, read only what changed. */
class JavaScriptGraph {
	reads = 0
	#config
	#settleNs
	#files = new Map()

	/** @param {{ remappings: [string, string][], libs: string[], cwd: string }} config */
	constructor(config, settleMs) {
		this.#config = config
		this.#settleNs = BigInt(settleMs) * 1000000n
	}

	build(entry, entryCode, overlay) {
		// The entry is not seeded: like the reference, a cycle back to an entry that is missing on disk fails.
		const sources = new Map()
		const modules = new Map()
		const stack = [[entry, { rawCode: entryCode }]]
		while (stack.length > 0) {
			const [id, source] = stack.pop()
			if (modules.has(id)) continue
			const { rawCode } = source
			const { imports, code } = this.#analyze(id, source)
			modules.set(id, { id, rawCode, importedIds: imports.map(({ absolute }) => absolute), code })
			for (const { absolute } of imports) {
				let next = sources.get(absolute)
				if (!next) {
					const text = overlay.get(absolute)
					next = text === undefined ? this.#load(absolute) : { rawCode: text }
					sources.set(absolute, next)
				}
				stack.push([absolute, next])
			}
		}
		return modules
	}

	#analyze(id, source) {
		// A nearer node_modules directory can capture a package import without any file changing.
		const moved = ({ path, absolute, isPackage }) =>
			isPackage && resolveImport(id, path, this.#config).absolute !== absolute
		if (source.analysis && !source.analysis.imports.some(moved)) return source.analysis
		const imports = resolveImports(id, source.rawCode, this.#config)
		const code = rewrite(source.rawCode, imports)
		if (!PRAGMAS.some((pragma) => pragma.test(code))) {
			throw taggedError('NoPragmaFoundError', 'No valid pragma statement found.')
		}
		source.analysis = { imports, code }
		return source.analysis
	}

	#load(path) {
		const started = BigInt(Date.now()) * 1000000n
		let stamp
		try {
			stamp = statSync(path, { bigint: true })
		} catch {
			// readFileSync reports the error with the message that the reference has
		}
		const known = this.#files.get(path)
		if (known && stamp && sameStamp(stamp, known.stamp)) return known
		this.reads++
		let source
		try {
			source = { rawCode: readFileSync(path, 'utf8'), stamp }
		} catch (cause) {
			throw taggedError('ReadFileError', `Read file error: ${cause.message}`, cause)
		}
		// A second edit within one timestamp tick is invisible, so do not trust a file that just changed.
		if (stamp?.isFile() && started - stamp.ctimeNs >= this.#settleNs) this.#files.set(path, source)
		else this.#files.delete(path)
		return source
	}
}

module.exports = { JavaScriptGraph, resolveImports }
