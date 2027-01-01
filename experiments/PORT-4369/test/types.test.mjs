import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { formatItem } from '../src/humanReadable.js'
import { generateDeclarations } from '../src/index.js'
import { compileMarket, createRandom, randomContract } from './support/artifacts.mjs'
import { loadReference, ts } from './support/dependencies.mjs'
import { isWholeAbiLost, openEditor, typecheck, unparsedSignatures } from './support/typescript.mjs'

const reference = await loadReference()

const PRELUDE = `import * as Reference from './reference.js'
import * as Ahead from './ahead.js'
import type { AbiParametersToPrimitiveTypes } from '@tevm/utils'
type Fits<X, Y> = [X] extends [Y] ? true : false
type Same<X, Y> = [X] extends [Y] ? ([Y] extends [X] ? true : false) : false
type Exact<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false
// Exact tells apart tuples whose repeated elements were built separately, though they print the
// same, so compare tuples by position.
type Plain<T> = T extends readonly unknown[]
  ? { [K in Exclude<keyof T, keyof readonly unknown[]> | 'length']: Plain<T[K]> }
  : T extends object ? { [K in keyof T]: Plain<T[K]> } : T
type IsAny<T> = 0 extends 1 & T ? true : false
type Not<T extends boolean> = T extends true ? false : true
const address = '0x0000000000000000000000000000000000000001'
`

/** A JSON value as the type that `as const` would give it. */
const constType = (value) => {
	if (Array.isArray(value)) return `readonly [${value.map(constType).join(', ')}]`
	if (typeof value !== 'object' || value === null) return JSON.stringify(value)
	return `{ ${Object.entries(value)
		.map(([key, field]) => `${JSON.stringify(key)}: ${constType(field)}`)
		.join('; ')} }`
}

const groupOf = (item) => (/^(view|pure)$/.test(item.stateMutability) ? 'read' : 'write')

/**
 * Two sets of assertions. The oracle derives argument types from solc's JSON ABI with
 * abitype, which involves no string parsing, and covers every function. Parity compares
 * with today's declarations wherever their string parser could read the signature.
 */
const equivalence = (artifacts) => {
	const counts = { oracle: 0, parity: 0, contractsAtParity: 0, unparsedToday: 0, contractsLostToday: 0 }
	const unparsed = unparsedSignatures(Object.values(artifacts).flatMap(({ abi }) => abi.map(formatItem)))
	const suspects = Object.keys(artifacts).filter((name) =>
		artifacts[name].abi.some((item) => unparsed.has(formatItem(item))),
	)
	const isLost = isWholeAbiLost(suspects.map((name) => artifacts[name].abi.map(formatItem)))
	const lost = new Set(suspects.filter((_, i) => isLost[i]))
	counts.contractsLostToday = lost.size
	let text = PRELUDE
	let position = 0
	const expect = (kind, condition) => {
		counts[kind]++
		text += `export const check${position++}: true = null as never as ${condition}\n`
	}
	for (const [name, { abi }] of Object.entries(artifacts)) {
		const r = `typeof Reference.${name}`
		const a = `typeof Ahead.${name}`
		const isUnparsed = (item) => unparsed.has(formatItem(item))
		counts.unparsedToday += abi.filter(isUnparsed).length
		text += `type ${name}Json = ${constType(abi)}\n`

		if (!abi.some(isUnparsed)) {
			counts.contractsAtParity++
			// FormatAbi widens `receive` to string, so contracts with anonymous events only have to fit.
			const relation = abi.some((item) => item.anonymous) ? 'Fits' : 'Same'
			text += `const ${name}R = Reference.${name}.withAddress(address).withCode('0x')\nconst ${name}A = Ahead.${name}.withAddress(address).withCode('0x')\n`
			expect('parity', `${relation}<${a}, ${r}>`)
			expect('parity', `${relation}<typeof ${name}A, typeof ${name}R>`)
			expect('parity', `${relation}<(${a})['humanReadableAbi'], (${r})['humanReadableAbi']>`)
			for (const group of ['read', 'write', 'events']) {
				expect('parity', `Exact<keyof (${r})['${group}'], keyof (${a})['${group}']>`)
			}
			for (const field of ['abi', 'bytecode', 'deployedBytecode', 'address', 'code', 'name']) {
				expect('parity', `Exact<Plain<(${r})['${field}']>, Plain<(${a})['${field}']>>`)
			}
			expect('parity', `Same<(${r})['deploy'], (${a})['deploy']>`)
			for (const event of new Set(abi.filter((item) => item.type === 'event').map((item) => item.name))) {
				expect('parity', `Same<(${r})['events']['${event}'], (${a})['events']['${event}']>`)
			}
		}

		const overloads = Map.groupBy(
			abi.map((item, i) => ({ item, i })).filter(({ item }) => item.type === 'function'),
			({ item }) => `['${groupOf(item)}']['${item.name}']`,
		)
		for (const [member, items] of overloads) {
			const inputs = items.map(({ i }) => `AbiParametersToPrimitiveTypes<${name}Json[${i}]['inputs']>`).join(' | ')
			expect('oracle', `Same<Parameters<(${a})${member}>, (${inputs}) & any[]>`)
			if (items.some(({ item }) => item.inputs.length)) {
				expect('oracle', `Not<IsAny<Parameters<(${a})${member}>[0]>>`)
			}
			if (lost.has(name) || items.some(({ item }) => isUnparsed(item))) continue
			expect('parity', `Same<Parameters<(${r})${member}>, Parameters<(${a})${member}>>`)
			expect('parity', `Exact<Plain<(${r})${member}['abi']>, Plain<(${a})${member}['abi']>>`)
			expect('parity', `Exact<(${r})${member}['humanReadableAbi'], (${a})${member}['humanReadableAbi']>`)
			if (abi.some((item) => item.type === 'error' && isUnparsed(item))) continue
			expect('parity', `Same<(${r})${member}, (${a})${member}>`)
			expect('parity', `Same<ReturnType<(${r})${member}>, ReturnType<(${a})${member}>>`)
		}
	}
	return { text, counts }
}

const compare = (artifacts, includeBytecode, change = (text) => text) => {
	const { text, counts } = equivalence(artifacts)
	const { diagnostics } = typecheck({
		'reference.d.ts': reference(artifacts, 'dts', includeBytecode, '@tevm/contract'),
		'ahead.d.ts': change(generateDeclarations(artifacts, includeBytecode, '@tevm/contract')),
		'equivalence.ts': text,
	})
	return {
		diagnostics: diagnostics.map((d) => ({ ...d, source: text.split('\n')[d.line - 1]?.slice(0, 260) })),
		counts,
	}
}

/** `fill(Order[])` is the only signature in the fixture that today's types cannot read. */
const withoutFill = ({ Market }) => ({ Market: { ...Market, abi: Market.abi.filter((item) => item.name !== 'fill') } })

test('compiled contract: every member has the same type as today', () => {
	for (const includeBytecode of [true, false]) {
		const { diagnostics, counts } = compare(withoutFill(compileMarket(includeBytecode)), includeBytecode)
		assert.deepEqual(diagnostics, [])
		assert.deepEqual(counts, { oracle: 9, parity: 40, contractsAtParity: 1, unparsedToday: 0, contractsLostToday: 0 })
	}
})

test('generated contracts: types match the ABI everywhere, and today wherever today parses', () => {
	const contracts = Number(process.env['TYPE_CASES'] ?? 60)
	const total = { oracle: 0, parity: 0, contractsAtParity: 0, unparsedToday: 0, contractsLostToday: 0 }
	for (let batch = 0; batch < contracts; batch += 10) {
		const artifacts = Object.fromEntries(
			Array.from({ length: 10 }, (_, i) => {
				const random = createRandom(9000 + batch + i)
				return [`C${batch + i}`, randomContract(random, { items: 8, anonymous: i % 4 === 0 })]
			}),
		)
		const { diagnostics, counts } = compare(artifacts, true)
		assert.deepEqual(diagnostics, [], `batch ${batch}`)
		for (const key of Object.keys(total)) total[key] += counts[key]
	}
	console.log(`${contracts} contracts: ${JSON.stringify(total)}`)
	assert.ok(total.contractsAtParity > contracts / 4)
})

const extra = process.env['ARTIFACTS']
test('contracts from ARTIFACTS: same types as today', {
	skip: !extra && 'set ARTIFACTS to a solc contracts JSON file',
}, () => {
	const { diagnostics, counts } = compare(JSON.parse(readFileSync(/** @type {string} */ (extra), 'utf8')), true)
	assert.deepEqual(diagnostics, [])
	console.log(`${extra}: ${JSON.stringify(counts)}`)
})

test('one batch function breaks a whole contract today, and not here', () => {
	const artifacts = compileMarket(true)
	const user = `import { Market } from './declarations.js'
Market.deploy('0x00', 250)
Market.write.fill([{ maker: '0x00', offered: [{ token: '0x00', amount: 1n }], expiry: 1 }])
Market.write.fill([{ maker: 7, offers: 'typo' }])
Market.write.fill(['not an order'])
Market.events.LotListed({ args: { nope: 1n } })
`
	const errors = (declarations) => {
		const { diagnostics } = typecheck({ 'declarations.d.ts': declarations, 'user.ts': user })
		return [...new Set(diagnostics.map(({ line, code }) => `line ${line} TS${code}`))]
	}
	// Today the valid deploy is rejected, and the three mistakes on lines 4 to 6 pass.
	assert.deepEqual(errors(reference(artifacts, 'dts', true, '@tevm/contract')), ['line 2 TS2554'])
	assert.deepEqual(
		errors(generateDeclarations(artifacts, true, '@tevm/contract')).map((error) => error.split(' TS')[0]),
		['line 4', 'line 5', 'line 6'],
	)
})

test('one function can remove every method today, depending on its parameter names', () => {
	// abitype's types take the letters r-e-t-u-r-n-s, in order after a struct argument, for a misplaced `returns`.
	const vault = (name) => {
		const number = (name) => ({ internalType: 'uint256', name, type: 'uint256' })
		const struct = (name, components) => ({ components, internalType: `struct ${name}`, name, type: 'tuple' })
		const inputs = [struct('reserve', [number('id')]), number(name), struct('limits', [number('end')])]
		return {
			Vault: {
				abi: [
					{ inputs: [], name: 'total', outputs: [number('')], stateMutability: 'view', type: 'function' },
					{ inputs, name: 'open', outputs: [], stateMutability: 'nonpayable', type: 'function' },
				],
			},
		}
	}
	const user = `import { Vault } from './declarations.js'
Vault.read.total()
Vault.write.open({ id: 1n }, 2n, { end: 3n })
Vault.write.open({ id: 1n }, 2n, { end: 'soon' })
`
	const errorLines = (declarations) =>
		typecheck({ 'declarations.d.ts': declarations, 'user.ts': user }).diagnostics.map(({ line }) => line)
	const today = (name) => errorLines(reference(vault(name), 'dts', false, '@tevm/contract'))
	const ahead = (name) => errorLines(generateDeclarations(vault(name), false, '@tevm/contract'))
	assert.deepEqual(today('amount'), [4])
	assert.deepEqual(today('turnover'), [2, 3, 4])
	assert.deepEqual(ahead('amount'), [4])
	assert.deepEqual(ahead('turnover'), [4])
})

test('negative controls: each kind of wrong declaration is detected', () => {
	const artifacts = withoutFill(compileMarket(true))
	const mutations = {
		'argument type': ['[id: bigint', '[id: number'],
		'missing function': [/ {4}getLots: .*\n/, ''],
		'mutability group': [/( {4}getLots: .*\n)([\s\S]* {2}write: \{\n)/, '$2$1'],
		'struct field': ['amount: bigint', 'amount: string'],
		'error set': [/(type _errorsMarket = )[^|]*\| /, '$1'],
		'ABI literal': ['readonly name: "LotListed"', 'readonly name: "LotListedX"'],
		'signature text': ['"function count() view returns (uint256)"', '"function count() view returns (uint8)"'],
		bytecode: ['bytecode: Hex', 'bytecode: undefined'],
		'any argument': ['[id: bigint, buyer: ', '[id: any, buyer: '],
	}
	for (const [label, [from, to]] of Object.entries(mutations)) {
		let changed = false
		const { diagnostics } = compare(artifacts, true, (text) => {
			const next = text.replace(from, /** @type {string} */ (to))
			changed = next !== text
			return next
		})
		assert.ok(changed, `${label}: mutation did not apply`)
		assert.ok(diagnostics.length > 0, `${label}: not detected`)
	}
})

const USER_CODE = `import { Market } from './Contract.sol'
const market = Market.withAddress('0x0000000000000000000000000000000000000001')
market.write.buy(1n)
market.write.buy(1n, '0x00')
market.write.list({ id: 0n, price: { token: '0x00', amount: 1n }, closesAt: 5, tags: ['0x00', '0x00'] })
market.events.LotListed({ args: { id: 1n } })
Market.deploy('0x00', 250)
market.write.buy('1')
market.read.receiptOf()
market.read.buy(1n)
market.write.list({ id: 0n, price: { token: '0x00', amount: 1 }, closesAt: 5n, tags: ['0x00'] })
market.events.LotListed({ args: { nope: 1n } })
Market.deploy('0x00', 250n)
`

test('user code gets the same errors on the same lines', () => {
	const artifacts = withoutFill(compileMarket(true))
	const errors = [
		reference(artifacts, 'dts', true, '@tevm/contract'),
		generateDeclarations(artifacts, true, '@tevm/contract'),
	].map((declarations) => {
		const { service, user } = openEditor(declarations, USER_CODE)
		const file = service.getProgram().getSourceFile(user)
		return service
			.getSemanticDiagnostics(user)
			.map(({ start, code }) => `line ${file.getLineAndCharacterOfPosition(start).line + 1} TS${code}`)
	})
	assert.deepEqual(errors[1], errors[0])
	assert.deepEqual([...new Set(errors[1].map((error) => Number(error.split(' ')[1])))], [8, 9, 10, 11, 12, 13])
})

test('editors show parameter names and NatSpec, which today they do not', () => {
	const artifacts = compileMarket(true)
	const text = "import { Market } from './Contract.sol'\nMarket.read.receiptOf(\n"
	const inspect = (declarations) => {
		const { service, user } = openEditor(declarations, text)
		const help = service.getSignatureHelpItems(user, text.length - 1, undefined)
		const hover = service.getQuickInfoAtPosition(user, text.indexOf('receiptOf') + 1)
		return {
			parameters: help.items[0].parameters
				.map((parameter) => ts.displayPartsToString(parameter.displayParts))
				.join(', '),
			documentation: ts.displayPartsToString(hover.documentation),
			definition: (service.getDefinitionAtPosition(user, text.indexOf('receiptOf') + 1) ?? []).length,
		}
	}
	const today = inspect(reference(artifacts, 'dts', true, '@tevm/contract'))
	const ahead = inspect(generateDeclarations(artifacts, true, '@tevm/contract'))
	assert.match(ahead.parameters, /\[id: bigint\]/)
	assert.doesNotMatch(today.parameters, /id:/)
	assert.equal(ahead.documentation, 'Receipt for a settled lot.')
	assert.equal(today.documentation, '')
	assert.deepEqual([today.definition, ahead.definition], [0, 1])
})

test('declarations are not expanded by awkward contract names', () => {
	const contract = compileMarket(false).Market
	const names = [
		'A',
		'_A',
		'class',
		'Contract',
		'createContract',
		'_abiA',
		'_contractA',
		'Hex',
		'Action',
		'Fields',
		'$',
	]
	const { diagnostics } = typecheck({
		'ahead.d.ts': generateDeclarations(
			Object.fromEntries(names.map((name) => [name, contract])),
			true,
			'@tevm/contract',
		),
		'user.ts': `import * as all from './ahead.js'\nexport const args: readonly [bigint][] = [${names.map((name) => `all.${name}.read.receiptOf(1n).args`).join(', ')}]\nexport const names: Record<Exclude<keyof typeof all, 'artifacts'>, 1> = { ${names.map((name) => `${name}: 1`).join(', ')} }\n`,
	})
	assert.deepEqual(diagnostics, [])
})
