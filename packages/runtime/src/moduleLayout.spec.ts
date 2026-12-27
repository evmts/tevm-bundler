import type { Artifacts } from '@tevm/compiler'
import { runSync } from 'effect/Effect'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { generateRuntime } from './index.js'
import type { ModuleType } from './types.js'

const input = (...names: string[]) =>
	Object.fromEntries(names.map((name) => [name, { abi: [], contractName: name }])) as unknown as Artifacts
const build = (names: string[], mode: ModuleType = 'ts') =>
	runSync(generateRuntime(input(...names), mode, false, '@tevm/contract'))
function parse(names: string[], mode: ModuleType = 'ts') {
	const file = ts.createSourceFile(
		mode === 'dts' ? 'file.d.ts' : 'file.' + mode,
		build(names, mode),
		ts.ScriptTarget.Latest,
		true,
	)
	const declarations = file.statements
		.filter(ts.isVariableStatement)
		.flatMap((s) => [...s.declarationList.declarations])
	const aliases = file.statements
		.filter(ts.isExportDeclaration)
		.flatMap((s) => (s.exportClause && ts.isNamedExports(s.exportClause) ? [...s.exportClause.elements] : []))
	return { file, declarations, aliases }
}
const assignments = (names: string[]) =>
	parse(names, 'cjs')
		.file.statements.filter(ts.isExpressionStatement)
		.map((s) => s.expression.getText())
const calls = (names: string[]) =>
	parse(names)
		.declarations.filter((d) => d.initializer && ts.isCallExpression(d.initializer))
		.map((d) => [d.name.getText(), d.initializer?.getText()])
it('a contract named createContract still invokes the imported factory exactly once', () => {
	expect(calls(['createContract'])).toEqual([['_tevm_createContract', 'createContract(_createContract)']])
})
it('a reserved name exports the actual local even when its preferred alias is occupied', () => {
	const { aliases } = parse(['_tevm_default', 'default'])
	expect(aliases.map((e) => [e.propertyName?.text, e.name.text])).toEqual([['__tevm_default', 'default']])
})
it('a helper local cannot shadow the binding of a later aliased contract', () => {
	expect(calls(['tevm_class', 'class'])).toEqual([
		['tevm_class', 'createContract(__tevm_class)'],
		['_tevm_class', 'createContract(_class)'],
	])
})
it('local names route each factory call to the right configuration across an underscore ladder', () => {
	expect(calls(['A', '_A', '__A'])).toEqual([
		['A', 'createContract(___A)'],
		['_A', 'createContract(____A)'],
		['__A', 'createContract(_____A)'],
	])
})
it('ordinary exports remain direct even between aliases', () => {
	const { file, aliases } = parse(['default', 'Book', 'await'])
	expect(aliases.map((a) => a.name.text)).toEqual(['default', 'await'])
	expect(file.statements.some((s) => s.getText() === 'export const Book = createContract(_Book);')).toBe(true)
})
it('raw artifact export occurs exactly once after the first alias is published', () => {
	const { file } = parse(['class', 'Book', 'default'])
	const lines = file.statements.map((s) => s.getText())
	expect(lines.filter((line) => line.startsWith('export const artifacts ='))).toHaveLength(1)
	expect(lines.findIndex((line) => line.startsWith('export const artifacts ='))).toBe(
		lines.indexOf('export { _tevm_class as class };') + 1,
	)
})
it('only TS contract configurations receive const assertions', () => {
	const { declarations } = parse(['Alpha', 'Beta'])
	expect(
		declarations.filter((d) => d.initializer && ts.isAsExpression(d.initializer)).map((d) => d.name.getText()),
	).toEqual(['_Alpha', '_Beta'])
})
it('ES module output has no residual assertions or declaration modifiers', () => {
	const { file } = parse(['class', 'Coin'], 'mjs')
	expect(file.text).not.toMatch(/\bas const\b|\bdeclare const\b/)
	expect(file.statements.filter(ts.isImportDeclaration)).toHaveLength(1)
})
it('CommonJS places the raw artifact assignment between first and second contract exports', () => {
	const lines = assignments(['First', 'Second'])
	expect(lines).toEqual([
		'module.exports.First = createContract(_First)',
		expect.stringMatching(/^module\.exports\.artifacts = /),
		'module.exports.Second = createContract(_Second)',
	])
})
it('CommonJS names reserved by ESM use ordinary named assignments', () => {
	expect(assignments(['await', 'class']).filter((line) => line.includes('createContract('))).toEqual([
		'module.exports.await = createContract(_await)',
		'module.exports.class = createContract(_class)',
	])
})
it('CommonJS module and require contract names never replace wrapper bindings', () => {
	const { declarations } = parse(['module', 'require', 'exports'], 'cjs')
	expect(declarations.map((d) => d.name.getText())).toEqual(['{ createContract }', '_module', '_require', '_exports'])
})
it('the generated module has one factory import for the entire contract set', () => {
	const { file } = parse(['A', 'Contract', 'createContract', 'default', '_A'])
	expect(file.statements.filter(ts.isImportDeclaration).map((i) => i.getText())).toEqual([
		"import { createContract } from '@tevm/contract'",
	])
})
it('an artifacts contract later in the input suppresses the aggregate retroactively', () => {
	expect(assignments(['Other', 'artifacts'])).toEqual([
		'module.exports.Other = createContract(_Other)',
		'module.exports.artifacts = createContract(_artifacts)',
	])
})
it('replaying a generation effect returns a stable snapshot despite later edits', () => {
	const inputs = input('Coin')
	const effect = generateRuntime(inputs, 'ts', false, 'tevm/contract')
	const before = runSync(effect)
	Object.assign(inputs, input('Later'))
	expect(runSync(effect)).toEqual(before)
	expect(runSync(generateRuntime(inputs, 'ts', false, 'tevm/contract'))).toContain('export const Later')
})
it('the empty-artifact diagnostic takes precedence over an unknown module type', () => {
	expect(() => runSync(generateRuntime({}, 'unknown' as ModuleType, false, 'tevm/contract'))).toThrow(/No artifacts/)
})
it('a failed generation does not reserve names in a later module', () => {
	expect(() => runSync(generateRuntime(input('Book'), 'other' as ModuleType, false, '@tevm/contract'))).toThrow(
		/Unknown module type/,
	)
	expect(calls(['Book'])).toEqual([['Book', 'createContract(_Book)']])
})

function declarations(names: string[]) {
	const { declarations, aliases } = parse(names, 'dts')
	const locals = new Map(declarations.map((d) => [d.name.getText(), d]))
	const exports = new Map(aliases.map((a) => [a.name.text, a.propertyName?.text]))
	const contract = (name: string) => {
		const type = locals.get(exports.get(name) ?? name)?.type
		if (!type || !ts.isTypeReferenceNode(type)) throw new Error('missing declaration ' + name)
		return type.typeArguments?.map((t) => t.getText()) ?? []
	}
	return { locals, exports, contract }
}
it('a declaration alias for Contract remains distinct from the imported type', () => {
	const { locals, exports } = declarations(['Contract'])
	expect(exports.get('Contract')).toBe('_tevm_Contract')
	expect(locals.get('_tevm_Contract')?.type?.getText()).toMatch(/^Contract</)
})
it('a declaration resolves an occupied name helper while keeping a free ABI helper', () => {
	const { contract, locals } = declarations(['Book', '_nameBook'])
	expect(contract('Book').slice(0, 2)).toEqual(['typeof __nameBook', 'typeof _abiBook'])
	expect(locals.get('__nameBook')?.type?.getText()).toBe('"Book"')
})
it('a declaration resolves an occupied ABI helper without redirecting its name type', () => {
	const { contract } = declarations(['_abiBook', 'Book'])
	expect(contract('Book').slice(0, 2)).toEqual(['typeof _nameBook', 'typeof __abiBook'])
	expect(contract('_abiBook')[1]).toBe('typeof _abi_abiBook')
})
it('multiple occupied declaration helpers stay distinct for one reserved export', () => {
	const { contract } = declarations(['_nameclass', '_abiclass', '__abiclass', 'class'])
	expect(contract('class').slice(0, 2)).toEqual(['typeof __nameclass', 'typeof ___abiclass'])
})
it('a reserved alias whose preferred local is also exported retains separate generic arguments', () => {
	const { contract } = declarations(['default', '_tevm_default'])
	expect(contract('default')[0]).toBe('typeof _namedefault')
	expect(contract('_tevm_default')[0]).toBe('typeof _name_tevm_default')
})
it('artifacts may be a typed contract alongside another contract whose name normally collides with its helper', () => {
	const { contract, locals } = declarations(['artifacts', '_abiartifacts'])
	expect(contract('artifacts')[1]).toBe('typeof __abiartifacts')
	expect(locals.get('artifacts')?.type?.getText()).toMatch(/^Contract</)
})
it('type helpers are ambient declarations without value initializers', () => {
	const { file, declarations } = parse(['Token', 'default'], 'dts')
	expect(declarations.every((d) => !d.initializer && d.type)).toBe(true)
	expect(
		file.statements.filter(ts.isVariableStatement).filter((s) => s.getText().startsWith('declare const')),
	).toHaveLength(5)
})
it('declarations import only a type and have no runtime dependency on the constructor', () => {
	const { file } = parse(['Coin', 'class'], 'dts')
	const imports = file.statements.filter(ts.isImportDeclaration)
	expect(imports.map((i) => i.importClause?.isTypeOnly)).toEqual([true])
	expect(file.text).not.toContain('createContract(')
})
it('a declaration alias retains the exact spelling of a case-sensitive contract name', () => {
	const { exports, contract } = declarations(['Contract', 'contract', 'CONTRACT'])
	expect([...exports.keys()]).toEqual(['Contract'])
	expect(contract('CONTRACT')[0]).toBe('typeof _nameCONTRACT')
})
it('declaration type queries point to existing private bindings after simultaneous collisions', () => {
	const names = ['A', '_abiA', '_nameA', 'class', '_tevm_class', '_abiclass']
	const { locals, contract } = declarations(names)
	const targets = names.flatMap((name) =>
		contract(name)
			.slice(0, 2)
			.map((t) => t.slice(7)),
	)
	expect(new Set(targets).size).toBe(names.length * 2)
	for (const target of targets) expect(locals.has(target)).toBe(true)
})
it('the ambient artifacts literal uses public keys even for aliased imports', () => {
	const { locals } = declarations(['createContract', 'default'])
	const literal = JSON.parse(locals.get('artifacts')?.type?.getText() ?? '{}')
	expect(literal).toEqual(input('createContract', 'default'))
})
it('changing only the package specifier leaves the generated module body unchanged', () => {
	const names = ['Contract', 'Token', '_Token']
	const scoped = build(names)
	const bundled = runSync(generateRuntime(input(...names), 'ts', false, 'tevm/contract'))
	expect(scoped.replace("'@tevm/contract'", "'tevm/contract'")).toBe(bundled)
})
it('factory calls preserve order across dollar-prefixed exports and helper collisions', () => {
	expect(calls(['$A', '_$A'])).toEqual([
		['$A', 'createContract(__$A)'],
		['_$A', 'createContract(___$A)'],
	])
})
it('a multiline contract notice attaches to the aliased factory declaration rather than its initializer', () => {
	const artifacts = { default: { abi: [], userdoc: { notice: 'Primary\ncontract' } } } as unknown as Artifacts
	const text = runSync(generateRuntime(artifacts, 'ts', false, 'tevm/contract'))
	const file = ts.createSourceFile('Notice.ts', text, ts.ScriptTarget.Latest, true)
	const declarations = file.statements.filter(ts.isVariableStatement)
	const comments = declarations.map((s) => ts.getJSDocCommentsAndTags(s).map((node) => node.getText()))
	expect(comments).toEqual([[], [expect.stringContaining('Primary\n * contract')], []])
})
