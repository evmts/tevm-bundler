// Error-tolerant configuration reader. Every problem is reported with its position and
// everything that is still valid is kept. Shared by the "improved current stack" arm and the
// evidence arm, so the comparison between them is only about repairing import resolution.
import fs from 'node:fs'
import path from 'node:path'
import { defaultConfig, jsonc } from './runtime.mjs'

const isString = (v) => typeof v === 'string'
const isStringList = (v) => Array.isArray(v) && v.every(isString)
const isBoolean = (v) => typeof v === 'boolean'
const FIELDS = {
	name: [(v) => v === '@tevm/ts-plugin', '"@tevm/ts-plugin"'],
	foundryProject: [(v) => isBoolean(v) || isString(v), 'a boolean or the path of a forge executable'],
	libs: [isStringList, 'an array of strings', (v) => (isString(v) ? [v] : undefined)],
	remappings: [(v) => v !== null && typeof v === 'object' && !Array.isArray(v), 'an object of prefix to target'],
	debug: [isBoolean, 'a boolean'],
	cacheDir: [isString, 'a string'],
	jsonAsConst: [(v) => isString(v) || isStringList(v), 'a string or an array of strings'],
}

/** Damerau-Levenshtein distance (adjacent transposition counts as one edit). */
export const editDistance = (a, b) => {
	const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)])
	for (let j = 1; j <= b.length; j++) rows[0][j] = j
	for (let i = 1; i <= a.length; i++) {
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1
			let best = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost)
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				best = Math.min(best, rows[i - 2][j - 2] + 1)
			rows[i][j] = best
		}
	}
	return rows[a.length][b.length]
}

export const nearest = (word, options, limit = 2) => {
	const ranked = options.map((o) => [editDistance(word.toLowerCase(), o.toLowerCase()), o]).sort((x, y) => x[0] - y[0])
	return ranked[0] && ranked[0][0] <= limit && ranked[1]?.[0] !== ranked[0][0] ? ranked[0][1] : undefined
}

export const position = (text, offset) => {
	const before = text.slice(0, offset).split(/\r\n|\r|\n/)
	return { line: before.length, column: before.at(-1).length + 1 }
}

const read = (file) => {
	try {
		return fs.readFileSync(file, 'utf8')
	} catch {
		return undefined
	}
}

/** Reads one config object, keeping valid fields. `node` is a jsonc-parser tree node. */
const readFields = (node, file, text, diagnostics) => {
	const config = {}
	const report = (at, message) => diagnostics.push({ file, ...position(text, at.offset), message })
	for (const property of node?.children ?? []) {
		const [keyNode, valueNode] = property.children ?? []
		if (!keyNode || !valueNode) continue
		let key = keyNode.value
		if (!Object.hasOwn(FIELDS, key)) {
			const meant = nearest(key, Object.keys(FIELDS))
			report(keyNode, meant ? `unknown option "${key}", read as "${meant}"` : `unknown option "${key}" ignored`)
			if (!meant || Object.hasOwn(config, meant)) continue
			key = meant
		}
		const [accepts, expected, coerce] = FIELDS[key]
		let value = jsonc.getNodeValue(valueNode)
		if (!accepts(value)) {
			report(valueNode, `"${key}" must be ${expected}`)
			value = coerce?.(value)
			if (value === undefined) continue
		}
		if (key === 'remappings') {
			const entries = []
			for (const entry of valueNode.children ?? []) {
				const [prefix, target] = entry.children ?? []
				if (target && isString(target.value)) entries.push([prefix.value, target.value])
				else if (prefix) report(prefix, `remapping "${prefix.value}" must have a string target`)
			}
			value = Object.fromEntries(entries)
		}
		config[key] = value
	}
	return config
}

const readJson = (file, diagnostics) => {
	const text = read(file)
	if (text === undefined) return undefined
	const errors = []
	const tree = jsonc.parseTree(text, errors, { disallowComments: false, allowTrailingComma: true })
	for (const e of errors) {
		const name = jsonc
			.printParseErrorCode(e.error)
			.replace(/([a-z])([A-Z])/g, '$1 $2')
			.toLowerCase()
		diagnostics.push({ file, ...position(text, e.offset), message: `invalid JSON: ${name}`, syntax: true })
	}
	return { text, tree }
}

/** @returns {{ config: object, diagnostics: object[], found: boolean }} */
export const readTolerant = (dir) => {
	const diagnostics = []
	let config
	for (const name of ['tevm.config.json', 'tevm.json']) {
		const parsed = readJson(path.join(dir, name), diagnostics)
		if (!parsed) continue
		config = readFields(parsed.tree, path.join(dir, name), parsed.text, diagnostics)
		break
	}
	if (!config) {
		const name = fs.existsSync(path.join(dir, 'jsconfig.json')) ? 'jsconfig.json' : 'tsconfig.json'
		const parsed = readJson(path.join(dir, name), diagnostics)
		const options = parsed?.tree && jsonc.findNodeAtLocation(parsed.tree, ['compilerOptions'])
		const plugins = options && jsonc.findNodeAtLocation(options, ['plugins'])
		const plugin = plugins?.children?.find((p) => jsonc.findNodeAtLocation(p, ['name'])?.value === '@tevm/ts-plugin')
		if (plugin) config = readFields(plugin, path.join(dir, name), parsed.text, diagnostics)
	}
	const remappings = { ...config?.remappings }
	const file = path.join(dir, 'remappings.txt')
	const text = read(file)
	for (const [index, raw] of (text ?? '').split(/\r\n|\r|\n/).entries()) {
		const line = raw.trim()
		if (!line) continue
		const at = line.indexOf('=')
		if (at < 1) {
			diagnostics.push({
				file,
				line: index + 1,
				column: 1,
				message: `"${line}" is not a prefix=target remapping, skipped`,
			})
			continue
		}
		const target = line.slice(at + 1).trim()
		remappings[line.slice(0, at).trim()] = /^(?:[A-Za-z]:)?[/\\]/.test(target) ? target : `${dir}/${target}`
	}
	return { config: { ...defaultConfig, ...config, remappings }, diagnostics, found: Boolean(config) }
}
