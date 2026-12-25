import { planContractBindings } from '../../../packages/runtime/src/planContractBindings.js'
import { formatItem, needsJsonAbi } from './humanReadable.js'
import { documentation, escapeComment } from './natspec.js'
import { abiItemType, argumentsType, propertyKey } from './typescriptTypes.js'

/** @typedef {import('./humanReadable.js').AbiItem} AbiItem */

const HEX = '`0x$' + '{string}`'

/**
 * Shared by every contract in a module. `Action` restates the read and write action
 * creators of `@tevm/contract` over types that are already computed, so no signature
 * string is parsed. `test/types.test.mjs` proves both spellings mutually assignable.
 */
const PRELUDE = `type Hex = ${HEX}
type Fields<TAddress, TCode> = (TCode extends undefined ? {} : { code: TCode }) & (TAddress extends undefined ? {} : { address: TAddress; to: TAddress })
type Action<TName, TInputs extends readonly unknown[], TItem, TSignature, TErrors, TAddress, TCode> = (<TArgs extends TInputs & any[] = TInputs & any[]>(...args: TArgs) => { functionName: TName; humanReadableAbi: [TSignature]; abi: readonly [TItem, ...(TItem | TErrors)[]] } & (TArgs['length'] extends 0 ? {} : { args: TArgs }) & Fields<TAddress, TCode>) & { functionName: TName; humanReadableAbi: [TSignature]; abi: readonly [TItem] } & Fields<TAddress, TCode>
`

/** @param {string} type @param {ReadonlyArray<number>} indices */
const union = (type, indices) => (indices.length ? indices.map((i) => `${type}[${i}]`).join(' | ') : 'never')

/**
 * @param {ReadonlyArray<AbiItem>} abi
 * @param {ReadonlyArray<string>} mutabilities
 * @param {{ items: string, signatures: string, errors: string }} types
 * @param {ReturnType<typeof documentation>} docs
 */
const actions = (abi, mutabilities, types, docs) => {
	/** @type {Map<string, number[]>} */
	const overloads = new Map()
	abi.forEach((item, i) => {
		if (item.type !== 'function' || !mutabilities.includes(item.stateMutability ?? 'nonpayable')) return
		const name = /** @type {string} */ (item.name)
		const indices = overloads.get(name)
		if (indices) indices.push(i)
		else overloads.set(name, [i])
	})
	let text = '{\n'
	for (const [name, indices] of overloads) {
		const items = indices.map((i) => /** @type {AbiItem} */ (abi[i]))
		const comment = items.flatMap(docs.forItem)
		if (comment.length) text += `    /** ${comment.join('\n     * ')} */\n`
		const inputs = items.map((item) => argumentsType(item.inputs)).join(' | ')
		text += `    ${propertyKey(name)}: Action<${JSON.stringify(name)}, ${inputs}, ${union(types.items, indices)}, ${union(types.signatures, indices)}, ${types.errors}, TAddress, TCode>\n`
	}
	return `${text}  }`
}

/**
 * Declarations whose types are computed here instead of inside the TypeScript checker.
 *
 * Exports the same names with the same types as `generateRuntime(..., 'dts', ...)`, and
 * adds NatSpec to each function plus Solidity parameter names in the argument tuples.
 *
 * @param {Record<string, any>} artifacts
 * @param {boolean} includeBytecode
 * @param {'tevm/contract' | '@tevm/contract'} contractPackage
 * @returns {string}
 */
export const generateDeclarations = (artifacts, includeBytecode, contractPackage) => {
	const names = Object.keys(artifacts)
	const plan = planContractBindings(names, ['_abi', '_items', '_signatures', '_errors', '_contract'])
	let text = `import type { Contract } from '${contractPackage}'\n\n${PRELUDE}\n`
	names.forEach((name, position) => {
		const { abi, userdoc, evm } = artifacts[name]
		const { binding, aliased, locals } = /** @type {(typeof plan.contracts)[number]} */ (plan.contracts[position])
		const abiType = /** @type {string} */ (locals['_abi'])
		const contractType = /** @type {string} */ (locals['_contract'])
		const signatures = /** @type {string} */ (locals['_signatures'])
		const errors = /** @type {string} */ (locals['_errors'])
		const jsonAbi = needsJsonAbi(abi)
		const items = jsonAbi ? /** @type {string} */ (locals['_items']) : abiType
		const docs = documentation(userdoc)
		const bytecode = includeBytecode && evm?.bytecode?.object ? 'Hex' : 'undefined'
		const deployedBytecode = includeBytecode && evm?.deployedBytecode?.object ? 'Hex' : 'undefined'
		const nameLiteral = JSON.stringify(name)
		const generic = `Contract<${nameLiteral}, ${abiType}, TAddress, ${bytecode}, ${deployedBytecode}, TCode>`
		const errorIndices = abi.flatMap((/** @type {AbiItem} */ item, /** @type {number} */ i) =>
			item.type === 'error' ? [i] : [],
		)
		const types = { items, signatures, errors }

		text += `type ${items} = readonly [\n${abi.map((/** @type {AbiItem} */ item) => `  ${abiItemType(item)}`).join(',\n')}\n]\n`
		if (jsonAbi) text += `type ${abiType} = readonly ${JSON.stringify(abi)}\n`
		text += `type ${signatures} = readonly ${JSON.stringify(abi.map(formatItem))}\n`
		text += `type ${errors} = ${union(items, errorIndices)}\n`
		text += `type ${contractType}<TAddress extends undefined | Hex, TCode extends undefined | Hex> = {
  address: TAddress
  abi: ${abiType}
  code: TCode
  bytecode: ${bytecode}
  deployedBytecode: ${deployedBytecode}
  humanReadableAbi: ${signatures}
  name?: ${nameLiteral}
  events: ${generic}['events']
  read: ${actions(abi, ['view', 'pure'], types, docs)}
  write: ${actions(abi, ['payable', 'nonpayable'], types, docs)}
  deploy: ${generic}['deploy']
  withAddress: <TNewAddress extends Hex>(address: TNewAddress) => ${contractType}<TNewAddress, TCode>
  withCode: (encodedBytecode: Hex) => ${contractType}<TAddress, Hex>
}\n`
		text += `/**\n * ${name} Contract (${bytecode === 'undefined' && deployedBytecode === 'undefined' ? 'no bytecode' : 'with bytecode'})\n`
		if (userdoc?.notice) text += ` * @notice ${escapeComment(userdoc.notice)}\n`
		text += ' * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation\n */\n'
		text += `${aliased ? `declare const ${binding}` : `export const ${name}`}: ${contractType}<undefined, undefined>\n`
		if (aliased) text += `export { ${binding} as ${name} }\n`
		text += '\n'
	})
	if (plan.exportsArtifacts) {
		text += `// solc artifacts of compilation\nexport const artifacts: ${JSON.stringify(artifacts, null, 2)}\n`
	}
	// Without this line TypeScript exports every helper above.
	return `${text}export {}\n`
}
