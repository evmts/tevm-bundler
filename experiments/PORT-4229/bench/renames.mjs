import path from 'node:path'
import { loadSolc } from '../src/deps.mjs'
import { SolidityIndex } from '../src/index.mjs'
import { applyEdits, RenameRefused, Workspace } from '../src/workspace.mjs'

/**
 * Renames random declarations in a real source tree and lets solc judge every result.
 * A rename may be refused. A rename that is offered and does not compile is a failure.
 * Usage: node renames.mjs [--count=60] [--naive] <directory>
 */
const flags = process.argv.slice(2).filter((arg) => arg.startsWith('--'))
const [directory] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const count = Number(flags.find((flag) => flag.startsWith('--count='))?.split('=')[1] ?? 60)
const naive = flags.includes('--naive')
const root = path.resolve(directory)
const solc = loadSolc()
const workspace = new Workspace({ root, Index: SolidityIndex })
const { index } = workspace
const files = index.files()
const decls = files
	.flatMap((file) => index.declarations(file))
	.filter((decl) => decl.role !== 'constructor' && decl.name)

let seed = 4229
const next = () => {
	seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
	return seed / 0x7fffffff
}
const errorsOf = (texts, edited) => {
	const affected = files.filter((file) => [...index.closure(file)].some((other) => edited.has(other)))
	const names = new Set(affected.flatMap((file) => [...index.closure(file)]))
	const sources = Object.fromEntries(
		[...names].map((file) => [file, { content: texts.get(file) ?? workspace.text(file) }]),
	)
	const settings = {
		evmVersion: 'osaka',
		remappings: index.compilerRemappings([...names]),
		outputSelection: { '*': { '*': ['abi'] } },
	}
	const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings })))
	return (output.errors ?? [])
		.filter(({ severity }) => severity === 'error')
		.map(({ formattedMessage }) => formattedMessage)
}

const outcome = { offered: 0, compiles: 0, broken: [], refused: {}, crashed: [], edits: 0, ms: [], kinds: {} }
for (let i = 0; i < count; i++) {
	const decl = decls[Math.floor(next() * decls.length)]
	const kind = decl.role && decl.kind !== 'contract' ? `${decl.role} ${decl.kind}` : decl.kind
	let edits
	const start = performance.now()
	try {
		if (naive) {
			// Negative control: rename the declaration only and see whether the judge notices.
			edits = new Map([[decl.file, [{ s: decl.s, e: decl.e, newText: 'renamed4229' }]]])
		} else edits = workspace.rename(decl.file, decl.s, 'renamed4229')
	} catch (error) {
		if (error instanceof RenameRefused) {
			const reason = error.message.replace(/'[^']*'/g, '…').replace(/ at .*| in .*/, '')
			outcome.refused[reason] = (outcome.refused[reason] ?? 0) + 1
		} else outcome.crashed.push(`${decl.name}: ${error.stack.split('\n').slice(0, 2).join(' ')}`)
		continue
	}
	outcome.ms.push(performance.now() - start)
	outcome.offered++
	outcome.kinds[kind] = (outcome.kinds[kind] ?? 0) + 1
	const texts = new Map([...edits].map(([file, list]) => [file, applyEdits(workspace.text(file), list)]))
	outcome.edits += [...edits.values()].reduce((sum, list) => sum + list.length, 0)
	const errors = errorsOf(texts, new Set(edits.keys()))
	if (errors.length)
		outcome.broken.push(
			`${path.relative(root, decl.file)} ${kind} ${decl.name}: ${errors[0].split('\n').slice(0, 2).join(' ').slice(0, 200)}`,
		)
	else outcome.compiles++
}
outcome.ms.sort((a, b) => a - b)
const { ms, broken, ...rest } = outcome
console.log(
	JSON.stringify(
		{
			directory: root.split(path.sep).slice(-2).join('/'),
			attempted: count,
			...rest,
			brokenCount: broken.length,
			broken: broken.slice(0, 5),
			renameMs: { median: Math.round(ms[ms.length >> 1]), p95: Math.round(ms[Math.floor(ms.length * 0.95)]) },
		},
		null,
		1,
	),
)
