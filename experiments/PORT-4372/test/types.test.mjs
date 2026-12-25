import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { compile, loadBaseline, loadCorpus, resolved, sample } from '../support/fixtures.mjs'
import { check, methods } from '../support/project.mjs'

const baseline = loadBaseline()
const candidate = (contracts, kind = 'dts', bytecode = false) => resolved(contracts, kind, bytecode, '@tevm/contract')
const corpus = loadCorpus()
const names = Object.keys(corpus)
const chunks = (list, size) => (list.length > 0 ? [list.slice(0, size), ...chunks(list.slice(size), size)] : [])

const PRELUDE = `
// Rebuilds a type member by member, so that identity compares members and not how they were combined.
// Tuples become objects because TypeScript 6.0.3 calls \`readonly [U, U]\` and \`readonly [V, W]\`
// different when U, V and W are identical types from different declarations.
type Members<T> = { [K in keyof T as T extends readonly unknown[] ? Extract<K, \`\${number}\` | 'length'> : K]: Deep<T[K]> }
type Deep<T> = T extends (...args: any) => any
	? T
	: T extends readonly unknown[]
		? { items: Members<T>; mutable: T extends unknown[] ? true : false; rest: number extends T['length'] ? Deep<T[number]> : never }
		: T extends object
			? Members<T>
			: T
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
declare function same<A, B>(identical: Same<Deep<A>, Deep<B>>): void
`

/** Asserts identity, not assignability, of every type a consumer can reach on contract `name`. */
const parity = (name, abi) => {
	const lines = [
		`import { ${name} as Old } from './old-${name}'`,
		`import { ${name} as New } from './new-${name}'`,
		PRELUDE,
	]
	const same = (type) => lines.push(`same<${type('Old')}, ${type('New')}>(true)`)
	for (const key of ['abi', 'humanReadableAbi', 'name', 'address', 'code', 'bytecode', 'deployedBytecode']) {
		same((side) => `(typeof ${side})['${key}']`)
	}
	for (const part of ['Parameters', 'ReturnType']) same((side) => `${part}<(typeof ${side})['deploy']>`)
	for (const key of ['read', 'write', 'events']) same((side) => `keyof (typeof ${side})['${key}']`)
	same((side) => `keyof typeof ${side}`)
	for (const [kind, method, overloads] of methods(abi)) {
		const member = `['${kind}'][${JSON.stringify(method)}]`
		for (const key of ['functionName', 'abi', 'humanReadableAbi']) same((side) => `(typeof ${side})${member}['${key}']`)
		same((side) => `Parameters<(typeof ${side})${member}>`)
		overloads.forEach(({ inputs }, i) => {
			const call = `${member}(${inputs.map((input) => sample(input).source).join(', ')})`
			const bound = ".withAddress('0x01').withCode('0x02')"
			for (const via of i === 0 ? ['', bound] : ['']) {
				// The one known difference: which literals an overloaded call keeps in `args`. Today infers
				// `"text"[]` for a `string[]` or the union of all overloads, where resolved calls infer the same
				// types as calls without overloads. What it keeps must be valid for today's method. A call
				// without arguments has no `args`, so it gets the strict check too.
				const compare =
					overloads.length === 1 || inputs.length === 0
						? 'same<typeof a, typeof b>(true)'
						: `same<Omit<typeof a, 'args'>, Omit<typeof b, 'args'>>(true); const c: Parameters<(typeof Old)${member}> = b.args; void c`
				lines.push(`{ const a = Old${via}${call}; const b = New${via}${call}; ${compare} }`)
			}
		})
	}
	for (const event of new Set(abi.filter(({ type }) => type === 'event').map((item) => item.name))) {
		same((side) => `Parameters<(typeof ${side})['events']['${event}']>`)
		same((side) => `ReturnType<(typeof ${side})['events']['${event}']>`)
	}
	// A function that asks for the exact kernel type still accepts the resolved contract.
	lines.push('export const accepted: typeof Old = New')
	return `${lines.join('\n')}\n`.replace(/(Old|New)(\.withAddress[^[]*)?\['(read|write)'\]/g, '$1$2.$3')
}

/**
 * Calls fall through to the last signature when a named one is wrong, so the named signatures are
 * compared with it directly. `Parameters` identity already ties the last signature to today's types.
 */
const disagreeingSignatures = (program, name) => {
	const checker = program.getTypeChecker()
	const file = program.getSourceFiles().find(({ fileName }) => fileName.endsWith(`/new-${name}.ts`))
	const contract = checker.getExportsOfModule(checker.getSymbolAtLocation(file)).find((symbol) => symbol.name === name)
	const show = (type) => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation)
	const members = (type) => type.getProperties().map((symbol) => [symbol.name, checker.getTypeOfSymbol(symbol)])
	const actions = members(checker.getTypeOfSymbol(contract)).filter(([key]) => key === 'read' || key === 'write')
	return actions
		.flatMap(([, type]) => members(type))
		.filter(([, type]) => {
			const signatures = type.getCallSignatures()
			const constraint = signatures[signatures.length - 1].typeParameters[0].getConstraint()
			const tuples = (constraint.isUnion() ? constraint.types : [constraint])
				.map((part) => part.types.find((member) => checker.isTupleType(member)))
				.map((tuple) => checker.getTypeArguments(tuple).map(show).join(', '))
				.filter((parameters) => parameters !== '')
			const named = signatures
				.slice(0, -1)
				.map(({ typeParameters }) => typeParameters.map((parameter) => show(parameter.getConstraint())).join(', '))
			return JSON.stringify(tuples.sort()) !== JSON.stringify(named.sort())
		})
		.map(([method]) => method)
}

const project = (selected, next) => {
	const files = {}
	for (const name of selected) {
		files[`old-${name}.d.ts`] = baseline({ [name]: corpus[name] }, 'dts', false)
		files[`new-${name}.ts`] = next({ [name]: corpus[name] })
		files[`${name}.ts`] = parity(name, corpus[name].abi)
	}
	return files
}

test('every reachable type is identical to today, except literals in the args of overloaded calls', {
	timeout: 1_200_000,
}, () => {
	let assertions = 0
	const differences = []
	for (const selected of chunks(names, 6)) {
		const files = project(selected, candidate)
		assertions += selected.reduce((n, name) => n + files[`${name}.ts`].split('(true)').length - 1, 0)
		const { diagnostics, program } = check(
			files,
			selected.flatMap((n) => [`${n}.ts`, `new-${n}.ts`]),
		)
		differences.push(
			...diagnostics.map(({ file, text, message }) => `${file}: ${text.slice(0, 300)}\n${message.slice(0, 300)}`),
		)
		for (const name of selected) assert.deepEqual(disagreeingSignatures(program, name), [], name)
	}
	assert.deepEqual(differences, [])
	assert.ok(assertions > 5_000, `${assertions} identity assertions ran`)
	console.log(`# ${assertions} identity assertions over ${names.length} contracts`)
})

test('control: the parity check accepts the candidate and rejects each single mutation of it', () => {
	const pair = '{ readonly type: "address" }, { readonly type: "address" }]'
	const mutations = {
		ERC20: [
			['', '', false],
			['Primitives[1]>(to: T0', 'Primitives[2]>(to: T0', true],
			['readonly name: "allowance"', 'readonly name: "allowances"', true],
			['readonly stateMutability: "view"', 'readonly stateMutability: "pure"', true],
			['readonly indexed: true', 'readonly indexed: any', true],
			['{ args: T }', '{ args?: T }', true],
			['$Errors = never', '$Errors = { type: "error" }', true],
			['(...args: T)', '(...args: T | any[])', true],
		],
		// Two parameters of one type and no names: the case in which tuple identity itself misreports.
		UniswapV2ERC20: [
			['', '', false],
			[pair, pair.replace('"address" }]', '"bytes20" }]'), true],
			[pair, pair.replace(', { readonly type: "address" }', ''), true],
			[`readonly [${pair}`, `[${pair}`, true],
		],
	}
	for (const [name, cases] of Object.entries(mutations)) {
		for (const [from, to, rejected] of cases) {
			const next = (contracts) => {
				const text = candidate(contracts)
				assert.ok(text.includes(from), `mutation target is present: ${from}`)
				return text.replace(from, to)
			}
			const { diagnostics, program } = check(project([name], next), [`${name}.ts`])
			assert.ok(
				diagnostics.every(({ code }) => code !== 2307),
				'both declarations resolve',
			)
			// Assignability would catch some of these too, so only failed identity assertions count.
			const identity = diagnostics.filter(({ text }) => text.includes('same<')).length
			const differences = identity + disagreeingSignatures(program, name).length
			assert.equal(differences > 0, rejected, from || `${name} unchanged`)
		}
	}
})

test('every wrong call today rejects is rejected, plus two that today accepts', () => {
	const contracts = compile('Exchange.sol')
	contracts.Exchange.abi = contracts.Exchange.abi.filter(({ name }) => !['report', 'RelayFailed'].includes(name))
	const order = "{ maker: '0x01', legs: [{ token: '0x02', amount: 1n }], expiry: 1, side: 0 }"
	const lines = `
C.write.fill(${order}, 1n)
C.write.fill(${order})
C.write.fill(${order}, 1)
C.write.fill(${order.replace('expiry: 1', 'expiry: 1n')}, 1n)
C.write.fill(${order.replace('amount: 1n', 'amount: "1"')}, 1n)
C.write.fill(${order.replace("maker: '0x01', ", '')}, 1n)
C.write.cancel(1n)
C.write.cancel('0x01', true)
C.write.cancel('0x01')
C.write.cancel(true)
C.read.fill
C.write.nothing()
C.read.quote([[${order}, ${order}]], '0x01020304')
C.read.quote([[${order}]], '0x01020304')
C.read.filled('no prefix')
C.read.operator(1)
C.events.Filled({ args: { maker: '0x01' } })
C.events.Filled({ args: { maker: 1n } })
C.withAddress('0x01').read.operator().to
C.withAddress('nope')
C.read.operator().to`
	const rejected = (generate, abi) => {
		const source = generate({ Exchange: { ...contracts.Exchange, abi } })
		const files = { 'c.d.ts': source, 'use.ts': `import { Exchange as C } from './c'${lines}\n` }
		return Array.from(new Set(check(files, ['use.ts']).diagnostics.map(({ line }) => line)))
	}
	const today = (input) => baseline(input, 'dts', false)
	const { abi } = contracts.Exchange
	const wrong = [2, 3, 4, 5, 6, 9, 10, 11, 12, 14, 15, 16, 18, 20, 21]
	assert.deepEqual(rejected(candidate, abi), wrong)
	// `Order[2][]` parses to `unknown[]`, and one such parameter widens every event filter (line 18).
	assert.deepEqual(
		rejected(today, abi),
		wrong.filter((line) => line !== 14 && line !== 18),
	)
	// Without that function the two designs agree on every line.
	const plain = abi.filter(({ name }) => name !== 'quote')
	assert.deepEqual(rejected(candidate, plain), rejected(today, plain))
	assert.ok(rejected(today, plain).includes(18))
})

test('types stay correct where the string form produces error types', () => {
	const contracts = compile('Exchange.sol')
	const use = (kind) => `import { Exchange as C } from './c'
C.write.report('0x01', 'reason')
C.write.report('0x01', 1n)
const name: 'error' = C.events.RelayFailed.abi[0].inputs[1].name
export { name, ${kind} }
const ${kind} = 1
`
	const { diagnostics } = check({ 'c.d.ts': candidate(contracts), 'use.ts': use('next') }, ['use.ts', 'c.d.ts'], {
		skipLibCheck: false,
	})
	assert.deepEqual(
		diagnostics.map(({ line }) => line),
		[2],
	)
	const today = check({ 'c.d.ts': baseline(contracts, 'dts', false), 'use.ts': use('today') }, ['use.ts']).diagnostics
	assert.ok(
		today.some(({ line }) => line === 3),
		'the string form types the parameter name as an error message',
	)
})

test('abitype Register overrides still apply', () => {
	const register =
		"import 'abitype'\ndeclare module 'abitype' { interface Register { addressType: string; bigIntType: number } }\n"
	const use =
		"import './register'\nimport { ERC20 as C } from './c'\nC.write.transfer('plain string', 5)\nC.write.transfer('plain string', 5n)\n"
	for (const source of [baseline({ ERC20: corpus.ERC20 }, 'dts', false), candidate({ ERC20: corpus.ERC20 })]) {
		const { diagnostics } = check({ 'c.d.ts': source, 'register.ts': register, 'use.ts': use }, ['use.ts'])
		assert.deepEqual(
			diagnostics.map(({ line }) => line),
			[3],
		)
	}
})

test('ts modules carry the same types as declarations, with bytecode', () => {
	const contracts = { ERC20: corpus.ERC20 }
	const files = {
		'a.d.ts': candidate(contracts, 'dts', true),
		'b.ts': candidate(contracts, 'ts', true),
		'use.ts': `import { ERC20 as Old } from './a'\nimport { ERC20 as New } from './b'\n${PRELUDE}
same<typeof Old, typeof New>(true)
export const code: \`0x\${string}\` = New.deploy('Name', 'SYM').bytecode\n`,
	}
	assert.deepEqual(check(files, ['use.ts', 'b.ts']).diagnostics, [])
})

test('editors get real parameter names and NatSpec', () => {
	const contracts = compile('Exchange.sol')
	const text = "import { Exchange as C } from './c'\nC.write.fill()\n"
	const describe = (source) => {
		const { program } = check({ 'c.d.ts': source, 'use.ts': text }, ['use.ts'])
		const checker = program.getTypeChecker()
		const file = program.getSourceFiles().find(({ fileName }) => fileName.endsWith('use.ts'))
		const access = file.statements[1].expression.expression
		const [signature] = checker.getSignaturesOfType(checker.getTypeAtLocation(access), ts.SignatureKind.Call)
		return {
			parameters: signature.getParameters().map(({ name }) => name),
			docs: ts.displayPartsToString(checker.getSymbolAtLocation(access.name).getDocumentationComment(checker)),
		}
	}
	const next = describe(candidate(contracts))
	assert.deepEqual(next.parameters, ['order', 'amount'])
	assert.match(next.docs, /Fills one order for up to `amount` units\./)
	assert.match(
		next.docs,
		/function fill\(\(address maker, \(address token, uint256 amount\)\[\] legs, uint48 expiry, uint8 side\) order/,
	)
	const today = describe(baseline(contracts, 'dts', false))
	assert.deepEqual(today, { parameters: ['args'], docs: '' })
})

test('known gap: some resolved contracts do not match a hand-written Contract<any, ...>', () => {
	const accepted = (generate) => {
		const files = {}
		for (const [i, selected] of chunks(names, 30).entries()) {
			for (const name of selected) files[`c-${name}.d.ts`] = generate({ [name]: corpus[name] }, 'dts', false)
			const imports = selected.map((name) => `import { ${name} } from './c-${name}'\naccept(${name})\n`).join('')
			files[`use${i}.ts`] = `import type { Contract } from '@tevm/contract'
declare const accept: (contract: Contract<any, any, any, any, any, any>) => void\n${imports}`
		}
		const roots = Object.keys(files).filter((name) => name.startsWith('use'))
		return names.length - check(files, roots).diagnostics.length
	}
	assert.equal(
		accepted((contracts) => baseline(contracts, 'dts', false)),
		names.length,
	)
	assert.equal(
		accepted((contracts) => candidate(contracts)),
		names.length - 87,
	)
})
