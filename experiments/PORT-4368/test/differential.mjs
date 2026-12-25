/**
 * Differential test: the ABI that `solmap` derives from declarations against the ABI that solc
 * compiles, for every contract of real packages.
 *
 *   node test/differential.mjs --modules <node_modules> [--out report.json] <package or directory>...
 *
 * solc is the oracle. Entries are compared as multisets, including names, internal types,
 * tuple components and mutability. `humanReadableAbi` is compared with abitype's formatter,
 * which today's generator uses. Exits 1 if any entry is missing or any extra entry is not an
 * error or event (the two classes solmap over-approximates by design).
 *
 * `--control` corrupts the mutability of one function per contract on the solc side. Every
 * contract with a function must then be reported, or the comparison proves nothing.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { solmapPath } from '../bench/lib.mjs'

const args = process.argv.slice(2)
const option = (name) => {
	const index = args.indexOf(name)
	return index === -1 ? undefined : args.splice(index, 2)[1]
}
const modules = realpathSync(resolve(option('--modules') ?? 'node_modules'))
const out = option('--out')
const control = args.includes('--control')
if (control) args.splice(args.indexOf('--control'), 1)
const require = createRequire(join(modules, 'x.js'))
const solc = require('solc')
const { formatAbi } = require('abitype')

const walk = (directory) =>
	readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name)
		if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(path)
		return entry.name.endsWith('.sol') ? [path] : []
	})

/** Finds an import the way Node does, from the importing file or from the modules directory. */
const findImport = (path) => {
	const candidate = [path, join(modules, path)].find((file) => existsSync(file))
	return candidate ? { contents: readFileSync(candidate, 'utf8') } : { error: 'not found' }
}

/** Compiles as many files as possible in one run, dropping the files that solc rejects. */
const compile = (files) => {
	let remaining = files
	const rejected = []
	for (;;) {
		const input = {
			language: 'Solidity',
			sources: Object.fromEntries(remaining.map((file) => [file, { content: readFileSync(file, 'utf8') }])),
			settings: { outputSelection: { '*': { '*': ['abi'] } } },
		}
		const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }))
		const errors = (output.errors ?? []).filter((error) => error.severity === 'error')
		if (errors.length === 0) return { contracts: output.contracts ?? {}, compiled: remaining, rejected }
		const guilty = new Set(errors.map((error) => error.sourceLocation?.file).filter(Boolean))
		const next = remaining.filter((file) => !guilty.has(file))
		// An error inside a dependency names a file that is not an entry: drop what imports it.
		const dropped =
			next.length < remaining.length
				? remaining.filter((file) => guilty.has(file))
				: remaining.filter((file) => compileOne(file).length > 0)
		if (dropped.length === 0) throw new Error(errors[0].formattedMessage)
		rejected.push(...dropped)
		remaining = remaining.filter((file) => !dropped.includes(file))
	}
}

const compileOne = (file) => {
	const input = {
		language: 'Solidity',
		sources: { [file]: { content: readFileSync(file, 'utf8') } },
		settings: { outputSelection: { '*': { '*': ['abi'] } } },
	}
	const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImport }))
	return (output.errors ?? []).filter((error) => error.severity === 'error')
}

const sortKeys = (value) => {
	if (Array.isArray(value)) return value.map(sortKeys)
	if (value === null || typeof value !== 'object') return value
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, sortKeys(value[key])]),
	)
}
/** Returns what is only in `left` and only in `right`, counting duplicates. */
const difference = (left, right) => {
	const counts = new Map()
	for (const item of right) counts.set(item, (counts.get(item) ?? 0) + 1)
	const onlyLeft = []
	for (const item of left) {
		const count = counts.get(item) ?? 0
		if (count === 0) onlyLeft.push(item)
		else counts.set(item, count - 1)
	}
	return { onlyLeft, onlyRight: [...counts].flatMap(([item, count]) => Array(count).fill(item)) }
}

const report = {}
let failed = false
for (const name of args) {
	const packaged = existsSync(join(modules, name))
	const root = realpathSync(packaged ? join(modules, name) : resolve(name))
	const version = packaged ? `@${require(`${name}/package.json`).version}` : ''
	const { contracts, compiled, rejected } = compile(walk(root))
	const lines = execFileSync(solmapPath(), ['abi', dirname(modules), ...compiled], { maxBuffer: 2 ** 30 })
	const ours = new Map(
		lines
			.toString()
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
			.map((entry) => [entry.file, entry]),
	)
	const totals = { files: compiled.length, rejectedBySolc: rejected.length, contracts: 0, exact: 0, entries: 0 }
	// ABI types include the word "constructor", which every plain object already has.
	const missing = Object.create(null)
	const extra = Object.create(null)
	const human = { compared: 0, different: 0 }
	const examples = []
	const problems = []
	for (const file of compiled) {
		const mine = ours.get(file)
		problems.push(...mine.problems.map((problem) => `${file}: ${problem}`))
		for (const [contract, { abi }] of Object.entries(contracts[file] ?? {})) {
			if (control) {
				const entry = abi.find(({ type }) => type === 'function')
				if (!entry) continue
				entry.stateMutability = entry.stateMutability === 'view' ? 'pure' : 'view'
			}
			totals.contracts++
			totals.entries += abi.length
			const theirs = abi.map((entry) => JSON.stringify(sortKeys(entry)))
			const found = (mine.contracts[contract]?.abi ?? []).map((entry) => JSON.stringify(sortKeys(entry)))
			const { onlyLeft, onlyRight } = difference(theirs, found)
			if (onlyLeft.length + onlyRight.length === 0) {
				totals.exact++
				human.compared++
				const expected = abi.length === 0 ? [] : formatAbi(abi)
				const texts = difference(expected, mine.contracts[contract].human)
				if (texts.onlyLeft.length + texts.onlyRight.length > 0) {
					human.different++
					examples.push({ file, contract, human: texts })
				}
			} else {
				examples.push({ file, contract, missing: onlyLeft, extra: onlyRight })
			}
			for (const [bucket, items] of [
				[missing, onlyLeft],
				[extra, onlyRight],
			]) {
				for (const item of items) {
					const { type } = JSON.parse(item)
					bucket[type] = (bucket[type] ?? 0) + 1
				}
			}
		}
	}
	report[name] = {
		version,
		...totals,
		missing,
		extra,
		human,
		problems,
		examples,
	}
	const structural = Object.keys(extra).some((type) => type !== 'error' && type !== 'event')
	if (Object.keys(missing).length > 0 || structural || human.different > 0) failed = true
	console.log(
		`${name}${version}: ${totals.exact}/${totals.contracts} contracts exact, ${totals.entries} entries in ${totals.files} files (${rejected.length} files rejected by solc)`,
	)
	console.log(
		`  missing ${JSON.stringify(missing)} extra ${JSON.stringify(extra)} human ABI differs in ${human.different}/${human.compared} problems ${problems.length}`,
	)
}
if (out) writeFileSync(out, `${JSON.stringify(report, null, '\t')}\n`)
if (control) {
	const unnoticed = Object.values(report).reduce((sum, { exact }) => sum + exact, 0)
	console.log(`control: ${unnoticed} corrupted contracts went unnoticed`)
	failed = unnoticed > 0
}
process.exitCode = failed ? 1 : 0
