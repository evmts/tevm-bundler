import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { listFiles, loadSolc } from '../src/deps.mjs'
import { createImportResolver, SolidityIndex } from '../src/index.mjs'
import { lex } from '../src/syntax.mjs'

/**
 * Checks the live index against solc on real source trees, then on the same trees with one token deleted.
 * Usage: node accuracy.mjs [--mutations=300] [--skip=regex] [--sabotage] <directory>...
 */
const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'))
const option = (name, fallback) => flags.find((flag) => flag.startsWith(`--${name}`))?.split('=')[1] ?? fallback
const directories = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const mutations = Number(option('mutations', '300'))
const skip = option('skip') ? new RegExp(option('skip')) : undefined
const solc = loadSolc()

const sorted = (value) =>
	Array.isArray(value)
		? value.map(sorted)
		: value && typeof value === 'object'
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((name) => [name, sorted(value[name])]),
				)
			: value
export const canonicalAbi = (abi) =>
	abi
		.map((item) => JSON.stringify(sorted(item)))
		.sort()
		.join('\n')

const random = (seed) => () => {
	seed = (seed + 0x6d2b79f5) | 0
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** Every reference solc resolves, as `offset -> file:offset of the declaration`. */
const solcReferences = (output, texts) => {
	const declarations = new Map()
	const refs = []
	const modules = new Set()
	let builtin = 0
	for (const [file, { ast }] of Object.entries(output.sources)) {
		const bytes = Buffer.from(texts.get(file))
		const convert = bytes.length === texts.get(file).length ? (n) => n : (n) => bytes.subarray(0, n).toString().length
		const start = (src) => convert(Number(src.split(':')[0]))
		const visit = (node) => {
			if (Array.isArray(node)) return node.forEach(visit)
			if (!node || typeof node !== 'object') return
			if (node.nodeType && node.id !== undefined) {
				if (node.nodeType === 'ImportDirective') modules.add(node.id)
				if (node.nameLocation && node.name) declarations.set(node.id, `${file}:${start(node.nameLocation)}`)
				const add = (src, id) =>
					id === undefined || id === null ? undefined : id < 0 ? builtin++ : refs.push({ file, s: start(src), id })
				if (node.nodeType === 'Identifier') add(node.src, node.referencedDeclaration)
				if (node.nodeType === 'MemberAccess') add(node.memberLocation, node.referencedDeclaration)
				if (node.nodeType === 'IdentifierPath') add(node.nameLocations.at(-1), node.referencedDeclaration)
			}
			for (const name in node) if (typeof node[name] === 'object') visit(node[name])
		}
		visit(ast)
	}
	// `import "./x.sol" as X`: uses of X itself have no declaration to compare. Uses of X.member do.
	const moduleAlias = refs.filter(({ id }) => modules.has(id)).length
	return {
		refs: refs.filter(({ id }) => !modules.has(id)).map((ref) => ({ ...ref, target: declarations.get(ref.id) })),
		builtin,
		moduleAlias,
	}
}

for (const directory of directories) {
	const root = path.resolve(directory)
	const files = listFiles(root, '.sol').filter((file) => !skip?.test(path.relative(root, file)))
	// Exact version pragmas would stop the bundled solc; they do not change what the names mean.
	const texts = new Map(
		files.map((file) => [
			file,
			readFileSync(file, 'utf8').replace(/pragma solidity =?(0\.8\.\d+);/, 'pragma solidity ^$1;'),
		]),
	)
	const read = (file) => texts.get(file) ?? (existsSync(file) ? readFileSync(file, 'utf8') : undefined)
	const createIndex = () => new SolidityIndex({ read, resolveImport: createImportResolver({ exists: existsSync }) })
	let index = createIndex()
	const time = (run) => {
		const start = performance.now()
		run()
		return Math.round(performance.now() - start)
	}
	const indexMs = time(() => {
		for (const file of files) index.bind(file)
		for (const file of files) index.abis(file)
	})
	for (const file of index.files()) if (!texts.has(file)) texts.set(file, index.text(file))
	const sources = Object.fromEntries([...texts].map(([file, content]) => [file, { content }]))
	const remappings = index.compilerRemappings([...texts.keys()])
	let output
	const solcMs = time(() => {
		const settings = { evmVersion: 'osaka', remappings, outputSelection: { '*': { '': ['ast'], '*': ['abi'] } } }
		output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })))
	})
	const errors = (output.errors ?? []).filter(({ severity }) => severity === 'error')
	if (errors.length) {
		console.log(JSON.stringify({ directory, skipped: errors[0].formattedMessage.split('\n').slice(0, 2).join(' ') }))
		continue
	}
	// Negative control: one renamed declaration in the index must be visible to this comparison.
	if (flags.includes('--sabotage')) {
		const victim = files.find((file) => /function \w+\(/.test(texts.get(file)))
		const wrong = texts.get(victim).replace(/function (\w+)\(/, 'function $1Renamed(')
		index.setFile(victim, wrong)
	}

	let abiEqual = 0
	const abiDifferent = []
	for (const [file, contracts] of Object.entries(output.contracts)) {
		for (const [name, { abi }] of Object.entries(contracts)) {
			const own = index.abis(file).get(name)?.abi
			if (own && canonicalAbi(own) === canonicalAbi(abi)) abiEqual++
			else abiDifferent.push(`${path.basename(file)}:${name}`)
		}
	}
	const { refs, builtin, moduleAlias } = solcReferences(output, texts)
	const own = new Map()
	for (const file of texts.keys())
		own.set(file, new Map(index.bind(file).refs.map((ref) => [ref.s, `${ref.decl.file}:${ref.decl.s}`])))
	const verdict = { same: 0, different: 0, missing: 0 }
	for (const ref of refs) {
		const found = own.get(ref.file).get(ref.s)
		verdict[found === undefined ? 'missing' : found === ref.target ? 'same' : 'different']++
	}
	const unresolved = files.reduce((sum, file) => sum + index.bind(file).unresolved.length, 0)

	// One token deleted inside a function body: what is still answered while the file does not compile?
	const next = random(4229)
	index = createIndex()
	const damage = {
		files: 0,
		solcAnswers: 0,
		abiKept: 0,
		abiExceptUsedErrors: 0,
		contracts: 0,
		refsKept: 0,
		refs: 0,
		crashes: 0,
		ms: [],
	}
	const candidates = files.filter(
		(file) => /\{[^}]*;/.test(texts.get(file)) && Object.keys(output.contracts[file] ?? {}).length,
	)
	const surface = (abi) => canonicalAbi(abi.filter(({ type }) => type !== 'error' && type !== 'event'))
	for (let tries = 0; damage.files < mutations && tries < mutations * 4; tries++) {
		const file = candidates[Math.floor(next() * candidates.length)]
		const original = texts.get(file)
		const bodies = []
		const collect = (decl) => {
			if (decl.body?.end) bodies.push(decl)
			for (const member of decl.members ?? []) collect(member)
		}
		for (const decl of index.unit(file).decls) collect(decl)
		if (!bodies.length) continue
		const owner = bodies[Math.floor(next() * bodies.length)]
		const inside = lex(original).tokens.filter((token) => token.s >= owner.body.start && token.e <= owner.body.end)
		const token = inside[Math.floor(next() * inside.length)]
		const text = original.slice(0, token.s) + original.slice(token.e)
		const closure = Object.fromEntries(
			[...index.closure(file)].map((name) => [name, { content: name === file ? text : texts.get(name) }]),
		)
		const settings = { evmVersion: 'osaka', remappings, outputSelection: { [file]: { '': ['ast'], '*': ['abi'] } } }
		const broken = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: closure, settings })))
		if (!(broken.errors ?? []).some(({ severity }) => severity === 'error')) continue
		damage.files++
		if (broken.contracts?.[file] || broken.sources?.[file]?.ast) damage.solcAnswers++
		const before = new Map(index.bind(file).refs.map((ref) => [ref.s, ref]))
		const start = performance.now()
		try {
			index.setFile(file, text)
			const abis = index.abis(file)
			const after = new Map(index.bind(file).refs.map((ref) => [ref.s, ref]))
			damage.ms.push(performance.now() - start)
			for (const [name, { abi }] of Object.entries(output.contracts[file])) {
				damage.contracts++
				const kept = abis.get(name)?.abi
				if (kept && canonicalAbi(kept) === canonicalAbi(abi)) damage.abiKept++
				if (kept && surface(kept) === surface(abi)) damage.abiExceptUsedErrors++
			}
			// References outside the damaged function must keep their meaning at their shifted position.
			const length = token.e - token.s
			for (const [s, ref] of before) {
				if (s >= owner.start && s <= owner.end) continue
				damage.refs++
				const now = after.get(s > token.s ? s - length : s)
				if (
					now?.name === ref.name &&
					now.decl.name === ref.decl.name &&
					now.decl.parent?.name === ref.decl.parent?.name
				)
					damage.refsKept++
			}
		} catch {
			damage.crashes++
		}
		index.setFile(file, original)
	}
	damage.ms.sort((a, b) => a - b)
	const { ms, ...counts } = damage
	console.log(
		JSON.stringify(
			{
				directory: root.split(path.sep).slice(-3).join('/'),
				files: files.length,
				lines: files.reduce((sum, file) => sum + texts.get(file).split('\n').length, 0),
				coldIndexMs: indexMs,
				coldSolcMs: solcMs,
				abi: { equal: abiEqual, different: abiDifferent.slice(0, 5), differentCount: abiDifferent.length },
				references: {
					...verdict,
					builtinIgnored: builtin,
					moduleAliasIgnored: moduleAlias,
					unresolvedByIndex: unresolved,
				},
				oneTokenDeleted: {
					...counts,
					indexMs: ms.length
						? { median: ms[ms.length >> 1].toFixed(1), p95: ms[Math.floor(ms.length * 0.95)].toFixed(1) }
						: undefined,
				},
			},
			null,
			1,
		),
	)
}
