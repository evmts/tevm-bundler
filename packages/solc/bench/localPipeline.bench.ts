import { beforeAll, bench } from 'vitest'
import { type Solc, solcCompile } from '../src/index.js'
import { artifact, file, input, local, source } from '../src/testing-utils.local.js'

const budget = { time: 160, warmupTime: 35, warmupIterations: 1, iterations: 4, throws: true }
let compiler: Solc
beforeAll(async () => {
	compiler = await local()
})
const members = Array.from({ length: 24 }, (_, i) => `uint32 public v${i};`).join('\n')
const body = `contract Entry { ${members} }`
const parse = input(body, { '*': { '': ['ast'] } }, { stopAfter: 'parsing' })
const selection = input(body, { '*': { '*': ['storageLayout'] } })
const graph = input('import "./Base.sol"; contract Entry is Base {}')
const callback = {
	import: (path: string) =>
		path === 'Base.sol' ? { contents: source(`contract Base {${members}}`) } : { error: path },
}
const docs = input(
	`/// @notice Example entry\n${body}`,
	{ '*': { '*': ['metadata', 'userdoc'] } },
	{ metadata: { useLiteralContent: true } },
)
const broken = input('contract Entry { Missing data; }')
const raw = JSON.stringify(input(body))
const backend = { compile: () => JSON.stringify({ sources: { [file]: { id: 0 } } }) }
const single = input('contract Entry { uint public value; }')
bench(
	'parse a source unit with 24 state variables',
	() => {
		const ast = compiler.compile(parse).sources[file]?.ast
		const contract = ast?.nodes.find((n) => n.nodeType === 'ContractDefinition')
		if (contract?.nodeType !== 'ContractDefinition' || contract.nodes.length !== 24) throw new Error('incomplete AST')
	},
	budget,
)
bench(
	'compute the storage layout for packed variables',
	() => {
		const rows = artifact(compiler.compile(selection)).storageLayout.storage
		if (rows.length !== 24 || rows.at(-1)?.slot !== '2') throw new Error('incorrect layout')
	},
	budget,
)
bench(
	'resolve inherited getters through an in-memory import callback',
	() => {
		if (artifact(compiler.compile(graph, callback)).abi.length !== 24) throw new Error('incomplete ABI')
	},
	budget,
)
bench(
	'extract user documentation and source metadata',
	() => {
		const result = artifact(compiler.compile(docs))
		if (result.userdoc.notice !== 'Example entry' || !JSON.parse(result.metadata).sources[file].content.includes('v23'))
			throw new Error('missing documentation')
	},
	budget,
)
bench(
	'report an unresolved type without generating artifacts',
	() => {
		const result = compiler.compile(broken)
		if (result.contracts || !result.errors?.some((error) => error.type === 'DeclarationError'))
			throw new Error('missing error')
	},
	budget,
)
bench(
	'compile pre-serialized input and read the resulting ABI',
	() => {
		if (artifact(JSON.parse(compiler.compile(raw))).abi.length !== 24) throw new Error('incomplete response')
	},
	budget,
)
bench(
	'serialize a request and decode a fixed source-only backend response',
	() => {
		if (solcCompile(backend, single).sources[file]?.id !== 0) throw new Error('bad response')
	},
	budget,
)
