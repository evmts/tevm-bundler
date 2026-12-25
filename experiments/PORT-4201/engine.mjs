/**
 * Incremental, declaration-level Solidity impact graph.
 *
 * A resolver normally answers "which files does this entry import?". This one answers the question a
 * developer waits on: "after this edit, can the module generated for this entry be different?".
 *
 * The generated module of a `.sol` import depends only on the ABI and user documentation of the
 * contracts in the entry file. `fingerprint(entry)` is built from everything that can reach those:
 *  - declarations reachable by name from the entry, without function bodies or plain comments
 *  - for each body, only how it uses names that can leak an error or event into an ABI
 * Whenever name-based reasoning could be ambiguous, the whole body is used instead.
 *
 * No Node imports: file access is injected, so the same file runs in Node, Bun, workers and browsers.
 */

const IDENT = 0
const LITERAL = 1
const PUNCT = 2
const DOC = 3

// solc ends a line comment at every one of these characters, not only at LF and CR.
const TOKEN =
	/[ \t\r\n]+|(\/\/[^\n\v\f\r\u0085\u2028\u2029]*|\/\*[\s\S]*?\*\/)|([A-Za-z_$][\w$]*)|("(?:[^"\\\r\n]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*'|\d[\w.]*)|([\s\S])/g

/** @param {string} code */
const tokenize = (code) => {
	const kinds = []
	const texts = []
	const starts = []
	let broken = false
	for (const match of code.matchAll(TOKEN)) {
		const [text, comment, ident, literal, punct] = match
		let kind
		if (ident !== undefined) kind = IDENT
		else if (literal !== undefined) kind = LITERAL
		else if (punct !== undefined) {
			if (punct === '"' || punct === "'" || punct > '~' || punct < ' ' || code.startsWith('/*', match.index))
				broken = true
			kind = PUNCT
		} else if (comment !== undefined && (text.startsWith('///') || (text.startsWith('/**') && text.length > 4)))
			kind = DOC
		else continue
		kinds.push(kind)
		texts.push(text)
		starts.push(match.index)
	}
	return { kinds, texts, starts, broken }
}

/** @param {string} raw */
const decodeString = (raw) => {
	const body = raw.slice(1, -1)
	if (!body.includes('\\')) return body
	const bytes = []
	const encoder = new TextEncoder()
	const pattern = /\\(?:\r\n|[\r\n])|\\x([\da-fA-F]{2})|\\u([\da-fA-F]{4})|\\([\s\S])|([^\\]+)/g
	for (const [, hex, unicode, escaped, plain] of body.matchAll(pattern)) {
		if (hex) bytes.push(Number.parseInt(hex, 16))
		else if (unicode) bytes.push(...encoder.encode(String.fromCharCode(Number.parseInt(unicode, 16))))
		else if (escaped) bytes.push(...encoder.encode({ n: '\n', r: '\r', t: '\t' }[escaped] ?? escaped))
		else if (plain) bytes.push(...encoder.encode(plain))
	}
	return new TextDecoder().decode(new Uint8Array(bytes))
}

const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])
const CALLABLE = new Set(['function', 'modifier', 'constructor', 'fallback', 'receive'])
const CONTAINER = new Set(['contract', 'interface', 'library'])
// An identifier after one of these is a use. After any other identifier it is a declaration.
const NOT_A_TYPE = new Set(['return', 'emit', 'revert', 'new', 'delete', 'else', 'do', 'throw'])

/**
 * @typedef {{ uses: Map<string, Set<string>>, locals: Set<string>, full: string }} Body
 * @typedef {{ kind: string, name: string, ids: Set<string>, body: Body | undefined }} Member
 * @typedef {{ name: string, skeleton: string, ids: Set<string>, members: Member[] }} Declaration
 * @typedef {{ specifier: string, start: number, end: number, line: number }} Import
 * @typedef {{ broken: boolean, imports: Import[], aliases: [string, string][], directives: string[], directiveIds: Set<string>,
 *   operators: boolean, declarations: Declaration[], digest: string }} Analysis
 */

/**
 * One lexical pass over a file. Never throws: text that does not nest is reported as `broken`,
 * and its imports are still returned so the graph survives a half-typed edit.
 * @param {string} code
 * @returns {Analysis}
 */
export const analyze = (code) => {
	const { kinds, texts, starts, broken: badToken } = tokenize(code)
	const count = texts.length
	let broken = badToken
	/** @type {Analysis} */
	const out = {
		broken,
		imports: [],
		aliases: [],
		directives: [],
		directiveIds: new Set(),
		operators: false,
		declarations: [],
		digest: '',
	}

	/** Index just past the bracket that closes the one at `open`. @param {number} open */
	const skipGroup = (open) => {
		const stack = []
		for (let i = open; i < count; i++) {
			if (kinds[i] !== PUNCT) continue
			if (OPEN.has(texts[i])) stack.push(texts[i])
			else if (CLOSE.has(texts[i])) {
				const top = stack.pop()
				if (`${top}${texts[i]}` !== '()' && `${top}${texts[i]}` !== '[]' && `${top}${texts[i]}` !== '{}') broken = true
				if (stack.length === 0) return i + 1
			}
		}
		broken = true
		return count
	}
	const nextCode = (/** @type {number} */ i) => {
		while (i < count && kinds[i] === DOC) i++
		return i
	}

	/** @param {number} from @param {number} to @returns {Body} */
	const readBody = (from, to) => {
		const code = []
		for (let i = from; i < to; i++) if (kinds[i] !== DOC) code.push(i)
		const uses = new Map()
		const locals = new Set()
		for (let c = 0; c < code.length; c++) {
			const i = code[c]
			if (kinds[i] !== IDENT) continue
			const name = texts[i]
			const next = texts[code[c + 1]] ?? ''
			let qualifier = ''
			for (let q = c; texts[code[q - 1]] === '.'; q -= 2) {
				const owner = code[q - 2]
				qualifier = `${kinds[owner] === IDENT ? texts[owner] : '?'}.${qualifier}`
				if (kinds[owner] !== IDENT) break
			}
			let contexts = uses.get(name)
			if (!contexts) uses.set(name, (contexts = new Set()))
			contexts.add(`${qualifier}${name}${next}`)
			const before = code[c - 1]
			const typed =
				kinds[before] === IDENT ? !NOT_A_TYPE.has(texts[before]) : texts[before] === ']' || texts[before] === ')'
			if (typed && (next === '=' || next === ';' || next === ',' || next === ')')) locals.add(name)
		}
		return { uses, locals, full: code.map((i) => texts[i]).join(' ') }
	}

	/**
	 * Reads one declaration, cutting callable bodies out of its skeleton.
	 * @param {number} start @param {string} name @param {boolean} container
	 */
	const readDeclaration = (start, name, container) => {
		/** @type {string[]} */
		const skeleton = []
		const ids = new Set()
		/** @type {Member[]} */
		const members = []
		let i = start
		const keep = (/** @type {number} */ to, /** @type {Set<string> | undefined} */ memberIds) => {
			for (; i < to; i++) {
				skeleton.push(texts[i])
				if (kinds[i] !== IDENT) continue
				ids.add(texts[i])
				memberIds?.add(texts[i])
			}
		}
		const readMember = () => {
			i = nextCode(i)
			const first = texts[i]
			const kind = CALLABLE.has(first) || first === 'error' || first === 'event' ? first : 'other'
			const nameAt = nextCode(i + 1)
			const memberIds = new Set()
			let end = i
			while (end < count && texts[end] !== ';' && texts[end] !== '{' && texts[end] !== '}') {
				end = kinds[end] === PUNCT && OPEN.has(texts[end]) ? skipGroup(end) : end + 1
			}
			let body
			if (CALLABLE.has(first) && texts[end] === '{') {
				keep(end, memberIds)
				const after = skipGroup(end)
				body = readBody(end + 1, after - 1)
				skeleton.push('{}')
				i = after
			} else {
				// Structs and enums end at a brace, everything else at a semicolon.
				while (end < count && texts[end] === '{') {
					end = skipGroup(end)
					if (first === 'struct' || first === 'enum') break
					while (end < count && texts[end] !== ';' && texts[end] !== '{' && texts[end] !== '}') {
						end = kinds[end] === PUNCT && OPEN.has(texts[end]) ? skipGroup(end) : end + 1
					}
				}
				if (first !== 'struct' && first !== 'enum') {
					if (texts[end] === ';') end++
					else broken = true
				}
				keep(Math.max(end, i + 1), memberIds)
			}
			members.push({ kind, name: kinds[nameAt] === IDENT ? texts[nameAt] : first, ids: memberIds, body })
		}
		if (container) {
			let open = start
			while (open < count && texts[open] !== '{') open = texts[open] === '(' ? skipGroup(open) : open + 1
			const close = skipGroup(open) - 1
			keep(Math.min(open + 1, count), undefined)
			while (i < close) {
				// Documentation belongs to the skeleton: it feeds userdoc.
				keep(Math.min(nextCode(i), close), undefined)
				if (i < close) readMember()
			}
			keep(Math.min(close + 1, count), undefined)
		} else {
			keep(nextCode(i), undefined)
			readMember()
		}
		out.declarations.push({ name, skeleton: skeleton.join(' '), ids, members })
		return i
	}

	for (let i = 0; i < count; ) {
		const start = i
		i = nextCode(i)
		if (i >= count) break
		const word = texts[i]
		if (word === ';') {
			i++
			continue
		}
		if (word === 'pragma' || word === 'using' || word === 'import') {
			let end = i
			let literal = -1
			while (end < count && texts[end] !== ';') {
				if (literal < 0 && kinds[end] === LITERAL && /^["']/.test(texts[end])) literal = end
				// A forgotten semicolon must not swallow the following statement.
				if (word === 'import' && end > i && (texts[end] === 'import' || CONTAINER.has(texts[end]))) break
				end++
			}
			if (texts[end] !== ';') broken = true
			const words = []
			for (let t = i; t < end; t++) if (kinds[t] !== DOC) words.push(texts[t])
			if (word === 'import') {
				if (literal >= 0) {
					const at = starts[literal]
					let line = 1
					for (let nl = code.indexOf('\n'); nl >= 0 && nl < at; nl = code.indexOf('\n', nl + 1)) line++
					out.imports.push({
						specifier: decodeString(texts[literal]),
						start: at,
						end: at + texts[literal].length,
						line,
					})
				} else broken = true
				for (let t = 1; t + 1 < words.length; t++) if (words[t] === 'as') out.aliases.push([words[t + 1], words[t - 1]])
			}
			if (word === 'using') {
				for (const text of words) if (/^[A-Za-z_$]/.test(text)) out.directiveIds.add(text)
			}
			out.directives.push(words.join(' '))
			i = texts[end] === ';' ? end + 1 : end
			continue
		}
		const at = word === 'abstract' ? nextCode(i + 1) : i
		if (CONTAINER.has(texts[at])) {
			i = readDeclaration(start, texts[nextCode(at + 1)] ?? '', true)
			continue
		}
		// Everything else at file level is a free function, type, error, event or constant.
		let name = texts[nextCode(i + 1)] ?? ''
		if (!['function', 'struct', 'enum', 'error', 'event', 'type'].includes(word)) {
			let t = i
			while (t < count && texts[t] !== '=' && texts[t] !== ';') t++
			do t--
			while (t > i && kinds[t] === DOC)
			name = texts[t]
		}
		const after = readDeclaration(start, name, false)
		i = Math.max(after, i + 1)
	}

	for (let i = 0; i < count; i++) {
		if (texts[i] === 'using' && !out.operators) {
			for (let t = i; t < count && texts[t] !== ';'; t++) {
				if (texts[t] === 'as') out.operators = true
			}
		}
	}
	out.broken = broken
	out.digest = JSON.stringify([
		out.directives,
		out.declarations.map((d) => [d.skeleton, d.members.map((m) => m.body?.full ?? '')]),
	])
	return out
}

/** Resolves `.` and `..`, always with `/` separators. @param {string} path */
const normalize = (path) => {
	const formatted = path.replace(/\\/g, '/')
	const root = /^(?:[A-Za-z]:)?\//.exec(formatted)?.[0] ?? ''
	const parts = []
	for (const part of formatted.slice(root.length).split('/')) {
		if (part === '..') parts.pop()
		else if (part && part !== '.') parts.push(part)
	}
	return root + parts.join('/')
}
const parent = (/** @type {string} */ path) => path.slice(0, Math.max(path.lastIndexOf('/'), 0))

/**
 * @typedef {{ read: (path: string) => string | undefined }} Files `read` returns undefined for a missing file.
 * @typedef {{ specifier: string, line: number, start: number, end: number, target: string | undefined, probed: string[], reason?: string }} Edge
 * @typedef {{ code: string, analysis: Analysis, edges: Edge[] | undefined }} Node
 * @typedef {{ pieces: Map<string, string> | undefined, problems: string[], files: string[] }} Fingerprint
 *   `pieces` keeps the last complete state while `problems` is not empty, so fixing a typo is not a change.
 */

/**
 * @param {{ files: Files, remappings?: Record<string, string>, libs?: readonly string[] }} options
 */
export const createImpactGraph = ({ files, remappings = {}, libs = [] }) => {
	const prefixes = Object.keys(remappings).sort((a, b) => b.length - a.length)
	/** @type {Map<string, Node | undefined>} */
	const nodes = new Map()
	/** @type {Map<string, Fingerprint>} Last fingerprint computed for each entry */
	const fingerprints = new Map()

	/** @param {string} from @param {string} specifier */
	const candidates = (from, specifier) => {
		const prefix = prefixes.find((key) => specifier.startsWith(key))
		if (prefix !== undefined) {
			const target = `${remappings[prefix]}${specifier.slice(prefix.length)}`
			const resolved = normalize(target)
			const root = normalize(remappings[prefix])
			if (!resolved.startsWith(root)) return { paths: [], reason: `escapes the target of remapping "${prefix}"` }
			const nested = /[\\/]$/.test(remappings[prefix]) || /^[\\/]/.test(specifier.slice(prefix.length))
			if (nested && resolved !== root && !resolved.startsWith(`${root}/`)) {
				return { paths: [], reason: `escapes the target of remapping "${prefix}"` }
			}
			return { paths: [resolved] }
		}
		if (specifier.startsWith('.')) return { paths: [normalize(`${parent(from)}/${specifier}`)] }
		if (/^(?:[A-Za-z]:)?[\\/]/.test(specifier)) return { paths: [normalize(specifier)] }
		const paths = []
		for (let dir = parent(from); ; dir = parent(dir)) {
			if (!dir.endsWith('/node_modules')) paths.push(normalize(`${dir}/node_modules/${specifier}`))
			if (!dir.includes('/')) break
		}
		for (const lib of libs) paths.push(normalize(`${lib}/${specifier}`))
		return { paths }
	}

	/** @param {string} path @returns {Node | undefined} */
	const load = (path) => {
		if (nodes.has(path)) return nodes.get(path)
		const code = files.read(path)
		if (code === undefined) {
			nodes.set(path, undefined)
			return undefined
		}
		/** @type {Node} */
		const node = { code, analysis: analyze(code), edges: undefined }
		nodes.set(path, node)
		return node
	}
	/** Resolved on first use, so deep import chains need no recursion. @param {string} path @param {Node} node */
	const edgesOf = (path, node) => {
		node.edges ??= node.analysis.imports.map(({ specifier, line, start, end }) => {
			const { paths, reason } = candidates(path, specifier)
			const probed = []
			for (const candidate of paths) {
				if (load(candidate)) return { specifier, line, start, end, target: candidate, probed }
				probed.push(candidate)
			}
			return { specifier, line, start, end, target: undefined, probed, reason: reason ?? 'file not found' }
		})
		return node.edges
	}

	/** @param {string} entry */
	const closure = (entry) => {
		/** @type {Map<string, Edge & { from: string } | undefined>} */
		const via = new Map([[entry, undefined]])
		const problems = []
		const chain = (/** @type {string} */ path) => {
			const steps = []
			for (let edge = via.get(path); edge; edge = via.get(edge.from)) steps.unshift(`${edge.from}:${edge.line}`)
			return steps
		}
		if (!load(entry)) problems.push(`${entry}: file not found`)
		for (const path of via.keys()) {
			const node = load(path)
			if (!node) continue
			if (node.analysis.broken) problems.push([...chain(path), `${path}: source does not parse`].join(' -> '))
			for (const edge of edgesOf(path, node)) {
				if (!edge.target) {
					problems.push(
						[...chain(path), `${path}:${edge.line}: import "${edge.specifier}" ${edge.reason}`].join(' -> '),
					)
				} else if (!via.has(edge.target)) via.set(edge.target, { ...edge, from: path })
			}
		}
		return { files: [...via.keys()], problems }
	}

	/** @param {string} entry @returns {Fingerprint} */
	const compute = (entry) => {
		const { files: paths, problems } = closure(entry)
		if (problems.length) return { pieces: undefined, problems, files: paths }

		/** @type {Map<string, { path: string, declaration: Declaration }[]>} */
		const byName = new Map()
		/** @type {Map<string, { path: string, declaration: Declaration, member: Member }[]>} */
		const callables = new Map()
		const containers = new Set()
		/** @template T @param {Map<string, T[]>} map @param {string} key @param {T} value */
		const push = (map, key, value) => {
			const values = map.get(key)
			if (values) values.push(value)
			else map.set(key, [value])
		}
		const pieces = new Map()
		const queue = new Set()
		let operators = false
		/** @type {[string, string][]} */
		const aliases = []
		for (const path of paths) {
			const node = /** @type {Node} */ (nodes.get(path))
			const { analysis } = node
			operators ||= analysis.operators
			aliases.push(...analysis.aliases)
			// Imports, pragmas and file-level `using` can change what any name means, so all of them count.
			pieces.set(
				`${path} (imports and directives)`,
				JSON.stringify([analysis.directives, edgesOf(path, node).map((e) => e.target)]),
			)
			for (const id of analysis.directiveIds) queue.add(id)
			for (const declaration of analysis.declarations) {
				push(byName, declaration.name, { path, declaration })
				containers.add(declaration.name)
				for (const member of declaration.members) {
					if (member.kind !== 'other') push(callables, member.name, { path, declaration, member })
				}
			}
		}

		// Names that can put an error or event into a contract's ABI, directly or through calls.
		const leaky = new Set()
		for (const [name, found] of callables)
			if (found.some(({ member }) => member.kind === 'error' || member.kind === 'event')) leaky.add(name)
		for (let grew = true; grew; ) {
			grew = false
			for (const [alias, name] of aliases) {
				if (leaky.has(name) && !leaky.has(alias)) {
					leaky.add(alias)
					grew = true
				}
			}
			for (const [name, found] of callables) {
				if (leaky.has(name)) continue
				for (const { member } of found) {
					const uses = member.body?.uses.keys() ?? []
					if ([...member.ids, ...uses].some((id) => leaky.has(id))) {
						leaky.add(name)
						grew = true
						break
					}
				}
			}
		}
		const aliased = new Set(aliases.flat())
		const ambiguous = (/** @type {string} */ name) => aliased.has(name) || (callables.get(name)?.length ?? 0) > 1

		const entryNode = /** @type {Node} */ (nodes.get(entry))
		const reached = new Set()
		/** @type {{ path: string, declaration: Declaration }[]} */
		const pending = []
		const visit = (/** @type {string} */ path, /** @type {Declaration} */ declaration) => {
			if (reached.has(declaration)) return
			reached.add(declaration)
			pending.push({ path, declaration })
		}
		const describe = (/** @type {string} */ path, /** @type {Declaration} */ declaration) => {
			for (const id of declaration.ids) queue.add(id)
			const bodies = declaration.members.map(({ body }) => {
				if (!body) return ''
				const relevant = [...body.uses.keys()].filter((id) => leaky.has(id)).sort()
				for (const id of relevant) {
					queue.add(id)
					for (const owner of callables.get(id) ?? []) visit(owner.path, owner.declaration)
				}
				const shadowed = [...body.locals].some((id) => leaky.has(id) || containers.has(id))
				if (operators || shadowed || relevant.some(ambiguous)) return `= ${body.full}`
				return relevant.map((id) => [.../** @type {Set<string>} */ (body.uses.get(id))].sort().join(' ')).join(' ')
			})
			const key = `${path} ${declaration.name}`
			const piece = JSON.stringify([declaration.skeleton, bodies])
			pieces.set(key, pieces.has(key) ? `${pieces.get(key)}${piece}` : piece)
		}
		for (const declaration of entryNode.analysis.declarations) visit(entry, declaration)
		const aliasTargets = new Map()
		for (const [alias, name] of aliases) push(aliasTargets, alias, name)
		const drain = () => {
			for (let next = pending.pop(); next; next = pending.pop()) describe(next.path, next.declaration)
		}
		drain()
		for (const id of queue) {
			for (const { path, declaration } of byName.get(id) ?? []) visit(path, declaration)
			for (const name of aliasTargets.get(id) ?? []) queue.add(name)
			drain()
		}
		return { pieces, problems, files: paths }
	}

	/** @param {Fingerprint | undefined} before @param {Fingerprint} after @returns {{ verdict: 'same' | 'changed' | 'unknown', why: string[] }} */
	const compare = (before, after) => {
		if (after.problems.length || !after.pieces) return { verdict: 'unknown', why: after.problems }
		if (!before?.pieces) return { verdict: 'changed', why: ['no previous fingerprint'] }
		const why = []
		for (const [key, piece] of after.pieces) if (before.pieces.get(key) !== piece) why.push(key)
		for (const key of before.pieces.keys()) if (!after.pieces.has(key)) why.push(`${key} (removed)`)
		return { verdict: why.length ? 'changed' : 'same', why }
	}

	return {
		/** Starts tracking an entry. @param {string} entry */
		track(entry) {
			const fingerprint = compute(entry)
			fingerprints.set(entry, fingerprint)
			return fingerprint
		},
		/**
		 * Applies created, edited or deleted files and classifies every tracked entry whose import closure they touch.
		 * `same`: the generated module cannot differ if the project compiles. `changed`: it may differ.
		 * `unknown`: the closure is incomplete or does not parse, so only the compiler can answer.
		 * @param {Iterable<string>} changed
		 */
		update(changed) {
			const dirty = new Set()
			for (const raw of changed) {
				const path = normalize(raw)
				const old = nodes.get(path)
				const known = nodes.has(path)
				const code = files.read(path)
				if (known && old?.code === code) continue
				if (!known) continue // Never imported and never probed: no entry can see it.
				if (code !== undefined && old) {
					const analysis = analyze(code)
					const visible = analysis.digest !== old.analysis.digest || analysis.broken !== old.analysis.broken
					const paths = (/** @type {Analysis} */ { imports }) =>
						JSON.stringify(imports.map(({ specifier }) => specifier))
					const rewired = paths(analysis) !== paths(old.analysis)
					const edges = rewired ? undefined : old.edges?.map((edge, i) => ({ ...edge, ...analysis.imports[i] }))
					nodes.set(path, { code, analysis, edges })
					if (visible) dirty.add(path)
					continue
				}
				// Created or deleted: re-resolve each import that uses it or that looked for it earlier in the search order.
				nodes.delete(path)
				dirty.add(path)
				for (const [importer, node] of nodes) {
					if (!node?.edges?.some((edge) => edge.target === path || edge.probed.includes(path))) continue
					node.edges = undefined
					dirty.add(importer)
				}
			}
			/** @type {Map<string, { verdict: 'same' | 'changed' | 'unknown', why: string[] }>} */
			const result = new Map()
			if (dirty.size === 0) return result
			for (const [entry, before] of fingerprints) {
				if (!before.files.some((file) => dirty.has(file))) continue
				const after = compute(entry)
				result.set(entry, compare(before, after))
				fingerprints.set(entry, { ...after, pieces: after.pieces ?? before.pieces })
			}
			return result
		},
		/** @param {string} entry */
		fingerprint: (entry) => fingerprints.get(entry),
		compare,
		closure,
		/** Source with every import literal replaced by its resolved path. @param {string} path */
		linked(path) {
			const node = /** @type {Node} */ (nodes.get(path))
			let out = ''
			let cursor = 0
			for (const { start, end, target } of edgesOf(path, node)) {
				out += node.code.slice(cursor, start) + JSON.stringify(target)
				cursor = end
			}
			return out + node.code.slice(cursor)
		},
	}
}
