import { beforeAll, expect, it } from 'vitest'
import type { Solc, SolcOutputSelection } from './index.js'
import { artifact, file, input, local, source } from './testing-utils.local.js'

let compiler: Solc
beforeAll(async () => {
	compiler = await local()
})
const flags = [false, true]
const body = 'contract Entry { uint public value; }'
it('all subsets of ABI, user documentation, metadata and layout select precisely their own fields', () => {
	const fields = ['abi', 'userdoc', 'metadata', 'storageLayout'] as const
	for (let mask = 0; mask < 16; mask++) {
		const requested = fields.filter((_, i) => mask & (1 << i))
		const result = compiler.compile(input(body, { '*': { '*': requested } }))
		expect(result.errors?.filter((e) => e.severity === 'error') ?? []).toEqual([])
		expect(Object.keys(result.contracts?.[file]?.['Entry'] ?? {}).sort()).toEqual(requested.sort())
	}
})
it('file and contract wildcards cover the expected cells of a two-file two-contract grid', () => {
	const files = [file, 'Other.sol']
	const names = ['Entry', 'Sibling']
	for (const path of [...files, '*'])
		for (const name of [...names, '*']) {
			const request = input(`${body} contract Sibling {}`, { [path]: { [name]: ['abi'] } })
			request.sources['Other.sol'] = { content: source(`${body} contract Sibling {}`) }
			const output = compiler.compile(request)
			for (const f of files)
				for (const n of names) {
					const selected = (path === '*' || path === f) && (name === '*' || name === n)
					expect(output.contracts?.[f]?.[n]?.abi !== undefined).toBe(selected)
				}
		}
})
it('the four combinations of file AST and contract ABI are independent', () => {
	for (const ast of flags)
		for (const abi of flags) {
			const selection: SolcOutputSelection = { '*': { '': ast ? ['ast'] : [], '*': abi ? ['abi'] : [] } }
			const output = compiler.compile(input(body, selection))
			expect(Boolean(output.sources?.[file]?.ast)).toBe(ast)
			expect(Boolean(output.contracts?.[file]?.['Entry']?.abi)).toBe(abi)
		}
})
it('all combinations of creation and deployed object selection preserve output independence', () => {
	for (const creation of flags)
		for (const deployed of flags) {
			const fields = [
				'abi' as const,
				...(creation ? ['evm.bytecode.object' as const] : []),
				...(deployed ? ['evm.deployedBytecode.object' as const] : []),
			]
			const { evm } = artifact(compiler.compile(input(body, { '*': { '*': fields } })))
			expect(Boolean(evm?.bytecode?.object)).toBe(creation)
			expect(Boolean(evm?.deployedBytecode?.object)).toBe(deployed)
		}
})
it('every pair of packed integer widths obeys slot capacity and offset rules', () => {
	for (const a of [8, 64, 128, 256])
		for (const b of [8, 64, 128, 256]) {
			const result = compiler.compile(
				input(`contract Entry {uint${a} left; uint${b} right;}`, { '*': { '*': ['storageLayout'] } }),
			)
			const rows = artifact(result).storageLayout.storage
			expect(rows).toMatchObject([
				{ label: 'left', slot: '0', offset: 0 },
				{ label: 'right', slot: a + b <= 256 ? '0' : '1', offset: a + b <= 256 ? a / 8 : 0 },
			])
		}
})
it('all public and internal visibility pairs expose exactly the externally callable functions', () => {
	for (const a of ['public', 'external', 'internal', 'private'])
		for (const b of ['public', 'external', 'internal', 'private']) {
			const result = compiler.compile(input(`contract Entry {function one() ${a} {} function two() ${b} {}}`))
			const names = artifact(result)
				.abi.flatMap((item) => (item.type === 'function' ? [item.name] : []))
				.sort()
			const expected = ['one', 'two'].filter((_, i) => ['external', 'public'].includes([a, b][i]!))
			expect(names).toEqual(expected)
		}
})
it('every success subset of a three-source fallback list stops at its first available source', () => {
	const candidates = ['alpha', 'beta', 'gamma']
	for (let mask = 0; mask < 8; mask++) {
		const request = input('')
		request.sources[file] = { urls: candidates }
		const available = candidates.filter((_, i) => mask & (1 << i))
		const visited: string[] = []
		const result = compiler.compile(request, {
			import: (name) => {
				visited.push(name)
				return available.includes(name) ? { contents: source(body) } : { error: 'missing' }
			},
		})
		expect(visited).toEqual(available.length ? candidates.slice(0, candidates.indexOf(available[0]!) + 1) : candidates)
		expect(Boolean(result.contracts?.[file]?.['Entry'])).toBe(available.length > 0)
	}
})
