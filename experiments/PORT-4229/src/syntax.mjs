/**
 * Error-tolerant Solidity reader.
 *
 * `solc` returns no syntax tree and no ABI as soon as a file has one error, which is the normal state of a file
 * that is being typed. This reader always returns every declaration it can recover, with exact spans, plus the list
 * of syntax errors it stepped over.
 */

const IDENT_START = /[A-Za-z_$]/
const TOKEN =
	/[A-Za-z_$][\w$]*|0[xX][\da-fA-F_]*|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE]-?\d[\d_]*)?|"(?:[^"\\\r\n]|\\[\s\S])*"?|'(?:[^'\\\r\n]|\\[\s\S])*'?|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|=>|\+\+|--|\*\*=?|&&|\|\||<<=?|>>>?=?|[-+*/%&|^=!<>]=|[^\s]/g

export const lex = (text) => {
	const tokens = []
	const errors = []
	let doc
	for (const match of text.matchAll(TOKEN)) {
		const v = match[0]
		const s = match.index
		const e = s + v.length
		const c = v[0]
		if (c === '/' && (v[1] === '/' || v[1] === '*')) {
			if (v[1] === '*' && (v.length < 4 || !v.endsWith('*/')))
				errors.push({ s, e: s + 2, message: 'Unterminated comment' })
			const isDoc = (v.startsWith('///') && v[3] !== '/') || (v.startsWith('/**') && v[3] !== '*' && v !== '/**/')
			if (isDoc) doc = { s: doc && v[1] === '/' ? doc.s : s, e }
			continue
		}
		let k = 'p'
		if (IDENT_START.test(c)) k = 'i'
		else if (c === '"' || c === "'") {
			k = 's'
			if (v.length < 2 || !v.endsWith(c)) errors.push({ s, e, message: 'Unterminated string' })
		} else if (/\d/.test(c) || (c === '.' && v.length > 1)) k = 'n'
		tokens.push({ k, v, s, e, doc })
		doc = undefined
	}
	tokens.push({ k: 'eof', v: '', s: text.length, e: text.length })
	return { tokens, errors }
}

const ELEMENTARY = /^(?:u?int\d*|bytes\d*|byte|address|bool|string|u?fixed(?:\d+x\d+)?|var)$/
const LOCATIONS = new Set(['memory', 'storage', 'calldata'])
const VISIBILITY = new Set(['public', 'private', 'internal', 'external'])
const MUTABILITY = new Set(['pure', 'view', 'payable'])
const VARIABLE_ATTRIBUTES = new Set([...VISIBILITY, 'constant', 'immutable', 'transient'])
const STATEMENT_KEYWORDS = new Set(
	'if else for while do return break continue emit revert try catch assembly unchecked delete new function returns is mapping struct enum contract import pragma'.split(
		' ',
	),
)
const PRECEDENCE = new Map(
	[['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['|'], ['^'], ['&'], ['<<', '>>', '>>>'], ['+', '-']]
		.concat([['*', '/', '%'], ['**']])
		.flatMap((operators, level) => operators.map((operator) => [operator, level + 1])),
)
const ASSIGNMENT = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>='])
const COMPARISON = new Set(['||', '&&', '==', '!=', '<', '>', '<=', '>='])

export const isIdentifier = (name) => /^[A-Za-z_$][\w$]*$/.test(name)

/** Parses one file. Every declaration carries `s`/`e` (name span) and `start`/`end` (full range). */
export const parse = (text, file) => {
	const { tokens, errors } = lex(text)
	let p = 0
	// Errors at declaration level mean the public surface of the file may be half typed.
	let damagedSurface = false
	let bodyDepth = 0

	const at = (value) => tokens[p].v === value && tokens[p].k !== 's'
	const peek = (offset = 1) => tokens[Math.min(p + offset, tokens.length - 1)]
	const eof = () => tokens[p].k === 'eof'
	const next = () => (eof() ? tokens[p] : tokens[p++])
	const eat = (value) => (at(value) ? next() : undefined)
	const previousEnd = () => (p ? tokens[p - 1].e : 0)
	const fail = (message) => {
		const token = tokens[p]
		errors.push({ s: token.s, e: Math.max(token.e, token.s), message })
		if (!bodyDepth) damagedSurface = true
	}
	const expect = (value) => {
		if (eat(value)) return true
		fail(`Expected '${value}'${eof() ? ' but reached the end of the file' : ` but got '${tokens[p].v}'`}`)
		return false
	}
	const lineBreakBefore = () => text.slice(previousEnd(), tokens[p].s).includes('\n')
	/** Statement and member terminator: a missing `;` at the end of a line does not swallow the next line. */
	const semicolon = () => {
		if (expect(';')) return
		while (!eof() && !at(';') && !at('}') && !at('{') && !lineBreakBefore() && !startsMember()) {
			if (STATEMENT_KEYWORDS.has(tokens[p].v)) return
			next()
		}
		eat(';')
	}
	const startsMember = () => {
		const { v } = tokens[p]
		const following = peek()
		switch (v) {
			case 'function':
				return following.k === 'i'
			case 'event':
			case 'error':
				return following.k === 'i' && peek(2).v === '('
			case 'modifier':
				return following.k === 'i' && ['(', '{', 'virtual', 'override'].includes(peek(2).v)
			case 'constructor':
				return following.v === '('
			case 'struct':
			case 'enum':
				return following.k === 'i' && peek(2).v === '{'
			case 'contract':
			case 'library':
			case 'interface':
				return following.k === 'i' && ['{', 'is', 'layout'].includes(peek(2).v)
			case 'abstract':
				return following.v === 'contract'
			default:
				return false
		}
	}
	const startsUnit = () => ['contract', 'library', 'interface', 'abstract'].includes(tokens[p].v) && startsMember()

	const declaration = (kind, token, parent, extra) => ({
		kind,
		name: token?.v ?? '',
		s: token?.s ?? tokens[p].s,
		e: token?.e ?? tokens[p].s,
		file,
		parent,
		...extra,
	})
	const identifier = (what) => {
		if (tokens[p].k === 'i') return next()
		fail(`Expected ${what}`)
		return undefined
	}
	const path = () => {
		const parts = []
		const first = identifier('a name')
		if (first) parts.push({ name: first.v, s: first.s, e: first.e })
		while (at('.') && peek().k === 'i') {
			next()
			const part = next()
			parts.push({ name: part.v, s: part.s, e: part.e })
		}
		return parts
	}

	// ---- types -------------------------------------------------------------------------------------------------
	/** Returns undefined without reporting when the tokens cannot start a type. */
	const type = () => {
		const token = tokens[p]
		if (token.k !== 'i') return undefined
		let result
		if (token.v === 'mapping') {
			next()
			expect('(')
			const key = type()
			const keyName = tokens[p].k === 'i' ? next().v : ''
			expect('=>')
			const value = type()
			const valueName = tokens[p].k === 'i' ? next().v : ''
			expect(')')
			result = { t: 'map', key, keyName, value, valueName }
		} else if (token.v === 'function') {
			if (peek().v !== '(') return undefined
			next()
			const params = parameters()
			let vis = 'internal'
			let mut = ''
			while (VISIBILITY.has(tokens[p].v) || MUTABILITY.has(tokens[p].v)) {
				const word = next().v
				if (VISIBILITY.has(word)) {
					// `function() external public x` : the second visibility belongs to the variable.
					vis = word
					if (VISIBILITY.has(tokens[p].v)) break
				} else mut = word
			}
			const returns = eat('returns') ? parameters() : []
			result = { t: 'fn', params, returns, vis, mut }
		} else if (ELEMENTARY.test(token.v)) {
			next()
			result = { t: 'elem', name: token.v, payable: token.v === 'address' && Boolean(eat('payable')) }
		} else if (STATEMENT_KEYWORDS.has(token.v)) return undefined
		else result = { t: 'path', parts: path() }
		while (at('[')) {
			next()
			const length = at(']') ? undefined : expression()
			if (!expect(']')) break
			result = { t: 'array', base: result, length }
		}
		return result
	}

	const parameters = (kind = 'param') => {
		const list = []
		if (!expect('(')) return list
		while (!eof() && !at(')')) {
			if (at('{') || at(';') || at('}') || startsMember()) break
			const start = tokens[p].s
			const parameterType = type()
			if (!parameterType) {
				fail('Expected a parameter type')
				while (!eof() && !['(', ')', ',', '{', '}', ';'].includes(tokens[p].v)) next()
				if (!eat(',')) break
				continue
			}
			let indexed = false
			while (
				LOCATIONS.has(tokens[p].v) ||
				(at('indexed') && [',', ')'].includes(peek().v) === false) ||
				at('indexed')
			) {
				if (next().v === 'indexed') indexed = true
			}
			const name = tokens[p].k === 'i' ? next() : undefined
			list.push(
				declaration('variable', name, undefined, {
					role: kind,
					type: parameterType,
					indexed,
					start,
					end: previousEnd(),
				}),
			)
			if (!eat(',')) break
		}
		expect(')')
		return list
	}

	// ---- expressions -------------------------------------------------------------------------------------------
	const list = (close) => {
		const items = []
		while (!eof() && !at(close)) {
			if (at(',')) {
				next()
				items.push(null)
				continue
			}
			if (at(';') || at('}') || startsMember()) break
			const before = p
			items.push(expression())
			if (!eat(',') || p === before) break
			if (at(close)) items.push(null)
		}
		expect(close)
		return items
	}
	const callArguments = () => (eat('(') ? list(')') : [])
	const namedArguments = () => {
		const names = []
		const args = []
		expect('{')
		while (!eof() && !at('}')) {
			const name = identifier('an argument name')
			if (!name) break
			names.push({ name: name.v, s: name.s, e: name.e })
			expect(':')
			args.push(expression())
			if (!eat(',')) break
		}
		expect('}')
		return { names, args }
	}
	const primary = () => {
		const token = tokens[p]
		if (token.k === 'n') {
			next()
			if (['wei', 'gwei', 'ether', 'seconds', 'minutes', 'hours', 'days', 'weeks'].includes(tokens[p].v)) next()
			return { t: 'lit', kind: 'num', value: token.v, s: token.s, e: token.e }
		}
		if (token.k === 's') {
			while (tokens[p].k === 's') next()
			return { t: 'lit', kind: 'str', s: token.s, e: previousEnd() }
		}
		if (token.k === 'i') {
			if ((token.v === 'hex' || token.v === 'unicode') && peek().k === 's') {
				next()
				while (tokens[p].k === 's' || at(token.v)) next()
				return { t: 'lit', kind: 'str', s: token.s, e: previousEnd() }
			}
			if (token.v === 'true' || token.v === 'false') {
				next()
				return { t: 'lit', kind: 'bool', s: token.s, e: token.e }
			}
			if (token.v === 'new') {
				next()
				return { t: 'new', type: type(), s: token.s, e: previousEnd() }
			}
			if (ELEMENTARY.test(token.v)) {
				next()
				return { t: 'type', type: { t: 'elem', name: token.v, payable: false }, s: token.s, e: token.e }
			}
			if (token.v === 'payable' || !STATEMENT_KEYWORDS.has(token.v) || token.v === 'revert') {
				next()
				return { t: 'id', name: token.v, s: token.s, e: token.e }
			}
		}
		if (at('(')) {
			next()
			return { t: 'tup', items: list(')'), s: token.s, e: previousEnd() }
		}
		if (at('[')) {
			next()
			return { t: 'arr', items: list(']'), s: token.s, e: previousEnd() }
		}
		fail(
			eof() ? 'Expected an expression but reached the end of the file' : `Expected an expression but got '${token.v}'`,
		)
		return { t: 'bad', s: token.s, e: token.s }
	}
	const postfix = () => {
		let node = primary()
		for (;;) {
			if (at('.')) {
				next()
				if (tokens[p].k === 'i' && !(lineBreakBefore() && peek().k === 'i')) {
					const name = next()
					node = { t: 'mem', obj: node, name: name.v, s: name.s, e: name.e }
				} else {
					fail('Expected a member name')
					return node
				}
			} else if (at('(')) {
				next()
				if (at('{')) {
					const { names, args } = namedArguments()
					expect(')')
					node = { t: 'call', fn: node, args, names, s: node.s, e: previousEnd() }
				} else node = { t: 'call', fn: node, args: list(')'), s: node.s, e: previousEnd() }
			} else if (at('[')) {
				next()
				const index = at(']') || at(':') ? undefined : expression()
				const slice = eat(':')
				const upper = slice && !at(']') ? expression() : undefined
				expect(']')
				node = { t: 'idx', obj: node, index, upper, slice: Boolean(slice), s: node.s, e: previousEnd() }
			} else if (at('{') && peek().k === 'i' && peek(2).v === ':') {
				const { names, args } = namedArguments()
				node = { t: 'opts', fn: node, args, names, s: node.s, e: previousEnd() }
			} else if (at('++') || at('--')) next()
			else return node
		}
	}
	const unary = () => {
		if (['!', '~', '-', '+', '++', '--', 'delete'].includes(tokens[p].v) && tokens[p].k !== 's') {
			const operator = next().v
			return { t: 'un', operator, x: unary(), s: tokens[p].s, e: previousEnd() }
		}
		return postfix()
	}
	const binary = (minimum) => {
		let left = unary()
		for (;;) {
			const operator = tokens[p].k === 'p' ? tokens[p].v : ''
			const level = PRECEDENCE.get(operator)
			if (!level || level < minimum) return left
			next()
			const right = binary(operator === '**' ? level : level + 1)
			left = { t: 'bin', operator, compares: COMPARISON.has(operator), l: left, r: right, s: left.s, e: previousEnd() }
		}
	}
	const expression = () => {
		const left = binary(1)
		if (at('?')) {
			next()
			const a = expression()
			expect(':')
			return { t: 'cond', c: left, a, b: expression(), s: left.s, e: previousEnd() }
		}
		if (tokens[p].k === 'p' && ASSIGNMENT.has(tokens[p].v)) {
			next()
			return { t: 'asg', l: left, r: expression(), s: left.s, e: previousEnd() }
		}
		return left
	}

	// ---- statements --------------------------------------------------------------------------------------------
	const localVariable = () => {
		const mark = p
		const errorMark = errors.length
		const damageMark = damagedSurface
		const start = tokens[p].s
		const variableType = type()
		if (variableType && errors.length === errorMark) {
			while (LOCATIONS.has(tokens[p].v)) next()
			if (tokens[p].k === 'i' && !STATEMENT_KEYWORDS.has(tokens[p].v) && [';', '=', ',', ')', '}'].includes(peek().v)) {
				return declaration('variable', next(), undefined, {
					role: 'local',
					type: variableType,
					start,
					end: previousEnd(),
				})
			}
		}
		p = mark
		errors.length = errorMark
		damagedSurface = damageMark
		return undefined
	}
	const tupleVariables = () => {
		const mark = p
		next()
		const vars = []
		for (;;) {
			if (at(',')) {
				next()
				vars.push(null)
				continue
			}
			if (at(')')) {
				vars.push(null)
				break
			}
			const variable = localVariable()
			if (!variable) {
				p = mark
				return undefined
			}
			vars.push(variable)
			if (!eat(',')) break
		}
		if (vars.some(Boolean) && at(')') && peek().v === '=') {
			next()
			return vars
		}
		p = mark
		return undefined
	}
	const simpleStatement = () => {
		const vars = at('(') ? tupleVariables() : undefined
		if (vars) {
			next()
			return { t: 'var', vars, init: expression() }
		}
		const variable = localVariable()
		if (variable) return { t: 'var', vars: [variable], init: eat('=') ? expression() : undefined }
		return { t: 'expr', x: expression() }
	}
	const assembly = () => {
		next()
		if (tokens[p].k === 's') next()
		if (at('(')) while (!eof() && next().v !== ')');
		const from = p
		if (!expect('{')) return { t: 'asm', tokens: [] }
		let depth = 1
		while (!eof() && depth && !(at('function') === false && startsMember())) {
			if (at('{')) depth++
			else if (at('}')) depth--
			next()
		}
		if (depth) fail("Expected '}'")
		return { t: 'asm', tokens: tokens.slice(from, p) }
	}
	const statement = () => {
		const token = tokens[p]
		if (at('{')) return block()
		if (token.k === 'i') {
			switch (token.v) {
				case 'unchecked':
					if (peek().v === '{') {
						next()
						return block()
					}
					break
				case 'assembly':
					return assembly()
				case 'if': {
					next()
					expect('(')
					const c = expression()
					expect(')')
					const kids = [
						{ t: 'expr', x: c },
						{ t: 'scope', kids: [statement()] },
					]
					if (eat('else')) kids.push({ t: 'scope', kids: [statement()] })
					return { t: 'scope', kids }
				}
				case 'while': {
					next()
					expect('(')
					const c = expression()
					expect(')')
					return { t: 'scope', kids: [{ t: 'expr', x: c }, statement()] }
				}
				case 'do': {
					next()
					const body = statement()
					expect('while')
					expect('(')
					const c = expression()
					expect(')')
					semicolon()
					return {
						t: 'scope',
						kids: [
							{ t: 'scope', kids: [body] },
							{ t: 'expr', x: c },
						],
					}
				}
				case 'for': {
					next()
					expect('(')
					const kids = []
					if (!at(';')) kids.push(simpleStatement())
					expect(';')
					if (!at(';')) kids.push({ t: 'expr', x: expression() })
					expect(';')
					if (!at(')')) kids.push({ t: 'expr', x: expression() })
					expect(')')
					kids.push(statement())
					return { t: 'scope', kids }
				}
				case 'try': {
					next()
					const kids = [{ t: 'expr', x: expression() }]
					const success = eat('returns') ? parameters('local') : []
					kids.push({ t: 'scope', params: success, kids: [block()] })
					while (at('catch')) {
						next()
						if (tokens[p].k === 'i') next()
						const params = at('(') ? parameters('local') : []
						kids.push({ t: 'scope', params, kids: [block()] })
					}
					return { t: 'scope', kids }
				}
				case 'return': {
					next()
					const x = at(';') || at('}') ? undefined : expression()
					semicolon()
					return { t: 'expr', x }
				}
				case 'break':
				case 'continue':
					next()
					semicolon()
					return { t: 'expr' }
				case 'emit': {
					next()
					const x = expression()
					semicolon()
					return { t: 'expr', x }
				}
				case 'revert':
					if (peek().k === 'i') {
						next()
						const x = expression()
						semicolon()
						return { t: 'expr', x }
					}
					break
			}
		}
		const result = simpleStatement()
		semicolon()
		return result
	}
	const block = () => {
		const start = tokens[p].s
		const kids = []
		if (!expect('{')) return { t: 'scope', kids }
		bodyDepth++
		while (!eof() && !at('}')) {
			if (startsMember()) break
			const before = p
			kids.push(statement())
			if (p === before) next()
		}
		expect('}')
		bodyDepth--
		return { t: 'scope', kids, start, end: previousEnd() }
	}

	// ---- declarations -----------------------------------------------------------------------------------------
	const adopt = (parent, children) => {
		for (const child of children) child.parent = parent
		return children
	}
	const overrides = () => {
		const paths = []
		if (eat('(')) {
			while (!eof() && !at(')')) {
				paths.push(path())
				if (!eat(',')) break
			}
			expect(')')
		}
		return paths
	}
	const functionDeclaration = (parent) => {
		const { s: start, doc } = tokens[p]
		const word = next().v
		const named = word === 'function' || word === 'modifier'
		const name = named ? identifier(`a ${word} name`) : undefined
		const result = declaration(word === 'modifier' ? 'modifier' : 'function', name, parent, {
			role: named ? word : word,
			start,
			doc,
			vis: named && parent?.role !== 'interface' ? undefined : 'external',
			mut: 'nonpayable',
			mods: [],
			overrides: [],
			returns: [],
		})
		result.params = adopt(result, word === 'modifier' && !at('(') ? [] : parameters())
		for (;;) {
			const { v, k } = tokens[p]
			if (k !== 'i' || startsMember()) break
			if (VISIBILITY.has(v)) result.vis = next().v
			else if (MUTABILITY.has(v)) result.mut = next().v
			else if (v === 'virtual') {
				next()
				result.virtual = true
			} else if (v === 'override') {
				next()
				result.isOverride = true
				result.overrides.push(...overrides())
			} else if (v === 'returns') {
				next()
				result.returns = adopt(result, parameters('return'))
			} else {
				const before = p
				const parts = path()
				result.mods.push({ path: parts, args: callArguments() })
				if (p === before) break
			}
		}
		result.vis ??= parent ? 'public' : 'internal'
		if (at('{')) result.body = block()
		else semicolon()
		result.end = previousEnd()
		return result
	}
	const eventOrError = (parent) => {
		const { s: start, doc } = tokens[p]
		const kind = next().v
		const result = declaration(kind, identifier(`an ${kind} name`), parent, { start, doc })
		result.params = adopt(result, parameters())
		result.anonymous = Boolean(eat('anonymous'))
		semicolon()
		result.end = previousEnd()
		return result
	}
	const struct = (parent) => {
		const { s: start, doc } = tokens[p]
		next()
		const result = declaration('struct', identifier('a struct name'), parent, { start, doc, fields: [] })
		if (expect('{')) {
			while (!eof() && !at('}') && !startsMember()) {
				const fieldStart = tokens[p].s
				const fieldType = type()
				const name = fieldType && identifier('a field name')
				if (name) {
					result.fields.push(
						declaration('variable', name, result, { role: 'field', type: fieldType, start: fieldStart, end: name.e }),
					)
				} else if (!fieldType) {
					fail('Expected a field type')
					next()
				}
				semicolon()
			}
			expect('}')
		}
		result.end = previousEnd()
		return result
	}
	const enumeration = (parent) => {
		const { s: start, doc } = tokens[p]
		next()
		const result = declaration('enum', identifier('an enum name'), parent, { start, doc, values: [] })
		if (expect('{')) {
			while (!eof() && !at('}')) {
				const name = identifier('an enum value')
				if (!name) break
				result.values.push(declaration('enumValue', name, result, { start: name.s, end: name.e }))
				if (!eat(',')) break
			}
			expect('}')
		}
		result.end = previousEnd()
		return result
	}
	const valueType = (parent) => {
		const { s: start, doc } = tokens[p]
		next()
		const result = declaration('udvt', identifier('a type name'), parent, { start, doc })
		expect('is')
		result.type = type()
		semicolon()
		result.end = previousEnd()
		return result
	}
	const using = () => {
		next()
		const result = { paths: [] }
		if (eat('{')) {
			while (!eof() && !at('}')) {
				result.paths.push(path())
				if (eat('as')) next()
				if (!eat(',')) break
			}
			expect('}')
		} else {
			result.library = path()
		}
		expect('for')
		if (!eat('*')) result.type = type()
		result.global = Boolean(eat('global'))
		semicolon()
		return result
	}
	const variable = (parent) => {
		const { s: start, doc } = tokens[p]
		const variableType = type()
		if (!variableType) return undefined
		const result = declaration('variable', undefined, parent, {
			role: parent ? 'state' : 'file',
			type: variableType,
			vis: 'internal',
			overrides: [],
			start,
			doc,
		})
		for (;;) {
			const { v } = tokens[p]
			if (v === 'override') {
				next()
				result.overrides.push(...overrides())
			} else if (VARIABLE_ATTRIBUTES.has(v)) {
				next()
				if (VISIBILITY.has(v)) result.vis = v
				if (v === 'constant') result.constant = true
			} else break
		}
		const name = identifier('a variable name')
		if (name) Object.assign(result, { name: name.v, s: name.s, e: name.e })
		if (eat('=')) {
			bodyDepth++
			result.init = expression()
			bodyDepth--
		}
		semicolon()
		result.end = previousEnd()
		return name ? result : undefined
	}
	const shared = (parent) => {
		const { v } = tokens[p]
		if (v === 'function' && peek().v !== '(') return functionDeclaration(parent)
		if ((v === 'event' || v === 'error') && peek().k === 'i') return eventOrError(parent)
		if (v === 'struct') return struct(parent)
		if (v === 'enum') return enumeration(parent)
		if (v === 'type' && peek(2).v === 'is') return valueType(parent)
		return undefined
	}
	/** True when a `}` is a stray one, because what follows can only live inside a contract. */
	const closesTooEarly = () => {
		const { v } = peek()
		if (v === '}') return true
		if (v === 'modifier' || v === 'constructor' || v === 'mapping') return true
		if (v !== 'function') return false
		for (let i = 2; i < 200; i++) {
			const token = peek(i)
			if (token.k === 'eof' || token.v === '{' || token.v === ';' || token.v === 'function') return false
			if (VISIBILITY.has(token.v)) return true
		}
		return false
	}
	const contract = () => {
		const { s: start, doc } = tokens[p]
		const isAbstract = Boolean(eat('abstract'))
		const role = next().v
		const result = declaration('contract', identifier(`a ${role} name`), undefined, {
			role,
			isAbstract,
			start,
			doc,
			bases: [],
			members: [],
			usings: [],
		})
		if (eat('is')) {
			do {
				if (tokens[p].k !== 'i') {
					fail('Expected a base contract')
					break
				}
				result.bases.push({ path: path(), args: callArguments() })
			} while (eat(','))
		}
		while (!eof() && !at('{') && !startsMember()) next()
		if (expect('{')) {
			while (!eof()) {
				if (at('}')) {
					if (!closesTooEarly()) break
					fail("Unexpected '}'")
					next()
					continue
				}
				if (startsUnit()) break
				const before = p
				const { v } = tokens[p]
				if (v === 'using') result.usings.push(using())
				else if (
					v === 'modifier' ||
					v === 'constructor' ||
					((v === 'receive' || v === 'fallback') && peek().v === '(')
				) {
					result.members.push(functionDeclaration(result))
				} else {
					const member = shared(result) ?? variable(result)
					if (member) result.members.push(member)
					else if (p === before) {
						fail(`Unexpected '${v}'`)
						while (!eof() && !at('}') && !at(';') && !startsMember()) next()
						eat(';')
					}
				}
				if (p === before) next()
			}
			expect('}')
		}
		result.end = previousEnd()
		return result
	}
	const importDirective = () => {
		next()
		const result = { symbols: [] }
		const pathToken = () => {
			if (tokens[p].k !== 's') {
				fail('Expected an import path')
				return
			}
			const token = next()
			result.path = token.v.slice(1, -1)
			result.s = token.s + 1
			result.e = token.e - 1
		}
		if (tokens[p].k === 's') {
			pathToken()
			if (eat('as')) result.module = identifier('an alias')?.v
		} else if (eat('*')) {
			expect('as')
			result.module = identifier('an alias')?.v
			expect('from')
			pathToken()
		} else if (expect('{')) {
			result.named = true
			while (!eof() && !at('}')) {
				const name = identifier('a symbol')
				if (!name) break
				const alias = eat('as') ? identifier('an alias') : undefined
				result.symbols.push({ name: name.v, s: name.s, e: name.e, alias: alias?.v })
				if (!eat(',')) break
			}
			expect('}')
			expect('from')
			pathToken()
		}
		semicolon()
		return result
	}

	const unit = { file, imports: [], decls: [], usings: [], errors, damagedSurface: false, names: new Set() }
	while (!eof()) {
		const before = p
		const { v } = tokens[p]
		if (v === 'pragma') {
			while (!eof() && !at(';') && !startsMember()) next()
			eat(';')
		} else if (v === 'import') unit.imports.push(importDirective())
		else if (v === 'using') unit.usings.push(using())
		else if (startsUnit() || ['contract', 'library', 'interface', 'abstract'].includes(v)) unit.decls.push(contract())
		else {
			const found = shared(undefined) ?? (tokens[p].k === 'i' ? variable(undefined) : undefined)
			if (found) unit.decls.push(found)
			else if (p === before) {
				fail(`Unexpected '${v}'`)
				next()
			}
		}
		if (p === before) next()
	}
	unit.damagedSurface = damagedSurface
	for (const token of tokens) if (token.k === 'i') unit.names.add(token.v)
	return unit
}
