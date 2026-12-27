import { describe, expect, it } from 'vitest'
import { needsExportAlias } from './needsExportAlias.js'
import { planContractBindings } from './planContractBindings.js'

const plan = (names: string[], prefixes = ['_']) => planContractBindings(names, prefixes)
const locals = (names: string[]) => plan(names).contracts.map((c) => c.locals['_'])
describe('public names and local allocation', () => {
	it('without a local request, aliasing still protects both package imports', () => {
		expect(plan(['Contract', 'createContract'], []).contracts).toEqual([
			{ name: 'Contract', binding: '_tevm_Contract', aliased: true, locals: {} },
			{ name: 'createContract', binding: '_tevm_createContract', aliased: true, locals: {} },
		])
	})
	it('case variants of a keyword are ordinary distinct public names', () => {
		expect(plan(['Class', 'class', 'CLASS']).contracts.map((c) => c.binding)).toEqual(['Class', '_tevm_class', 'CLASS'])
	})
	it('strict-mode restricted identifiers need an alias even outside a function', () => {
		expect(['eval', 'arguments'].every(needsExportAlias)).toBe(true)
	})
	it('contextual TypeScript words do not unnecessarily rename value exports', () => {
		expect(['as', 'from', 'readonly', 'type', 'satisfies', 'get', 'set'].filter(needsExportAlias)).toEqual([])
	})
	it('module-only and generator keywords use aliases', () => {
		expect(['await', 'yield', 'import', 'export', 'default'].every(needsExportAlias)).toBe(true)
	})
	it('keyword prefixes in larger Solidity identifiers stay intact', () => {
		const names = ['$class', 'class$', 'default1', '_return', 'ContractFactory']
		expect(plan(names).contracts.map((c) => c.binding)).toEqual(names)
	})
	it('the artifacts export is suppressed only by an exact owner', () => {
		expect(plan(['Artifacts', '_artifacts', 'artifacts$']).exportsArtifacts).toBe(true)
		expect(plan(['A', 'artifacts', 'B']).exportsArtifacts).toBe(false)
	})
	it('the generated artifact aggregate reserves its own binding before locals', () => {
		expect(plan(['facts'], ['arti']).contracts[0]?.locals).toEqual({ arti: '_artifacts' })
	})
	it('Node wrapper parameters cannot be used as generated configuration locals', () => {
		expect(locals(['_dirname', '_filename'])).toEqual(['___dirname', '___filename'])
	})
	it('a public name and a Node wrapper reservation can form one collision chain', () => {
		expect(locals(['_dirname', '___dirname'])).toEqual(['____dirname', '_____dirname'])
	})
	it('a late export blocks an earlier alias candidate', () => {
		expect(plan(['default', '_tevm_default']).contracts[0]?.binding).toBe('__tevm_default')
	})
	it('an alias skips consecutive occupied candidates but stops before a later gap', () => {
		const { contracts } = plan(['_tevm_class', '__tevm_class', '____tevm_class', 'class'])
		expect(contracts.at(-1)?.binding).toBe('___tevm_class')
	})
	it('all alias names are allocated before the first runtime config', () => {
		const { contracts } = plan(['tevm_default', 'default'])
		expect(contracts[0]?.locals['_']).toBe('__tevm_default')
		expect(contracts[1]?.binding).toBe('_tevm_default')
	})
	it('a local skips both an explicit binding and a disambiguated alias', () => {
		expect(locals(['tevm_class', 'class', '_tevm_class'])).toEqual(['___tevm_class', '_class', '____tevm_class'])
	})
	it('the earliest free underscore depth is selected separately for each stem', () => {
		expect(locals(['Box', '_Box', '___Box', 'Jar'])).toEqual(['__Box', '____Box', '_____Box', '_Jar'])
	})
	it('an underscore-only contract ladder still receives distinct locals', () => {
		expect(locals(['_', '__', '___'])).toEqual(['____', '_____', '______'])
	})
	it('declaration name and ABI namespaces advance independently', () => {
		const result = plan(['Coin', '_nameCoin', '__nameCoin', '_abiCoin'], ['_name', '_abi'])
		expect(result.contracts[0]?.locals).toEqual({ _name: '___nameCoin', _abi: '__abiCoin' })
	})
	it('cross-prefix collisions are resolved in request order', () => {
		const { contracts } = plan(['A', 'bA'], ['_b', '_'])
		expect(contracts[0]?.locals).toEqual({ _b: '_bA', _: '_A' })
		expect(contracts[1]?.locals).toEqual({ _b: '_bbA', _: '__bA' })
	})
	it('configuration claims respect a binding equal to the requested prefix plus name', () => {
		const { contracts } = plan(['tract'], ['Con', 'createCon'])
		expect(contracts[0]?.locals).toEqual({ Con: '_Contract', createCon: '_createContract' })
	})
	it('reordering contracts can reassign private locals but never public alias targets', () => {
		const names = ['_tevm_default', 'tevm_default', 'default', '__tevm_default']
		const bindings = (order: string[]) => Object.fromEntries(plan(order).contracts.map((c) => [c.name, c.binding]))
		expect(bindings(names)).toEqual(bindings([...names].reverse()))
	})
	it('planning works with frozen input and keeps insertion order', () => {
		const names = Object.freeze(['Z', 'A', 'default', 'B'])
		const result = planContractBindings(names, Object.freeze(['_name', '_abi']))
		expect(result.contracts.map((c) => c.name)).toEqual(names)
	})
	it('consumer edits to a returned plan cannot affect future allocations', () => {
		const first = plan(['Token', '_Token'])
		const token = first.contracts[0]
		if (!token) throw new Error('missing Token')
		token.locals['_'] = 'edited'
		token.binding = 'edited'
		expect(plan(['Token', '_Token']).contracts[0]).toMatchObject({ binding: 'Token', locals: { _: '__Token' } })
	})
})
