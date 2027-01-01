/**
 * Solidity ABI types written as TypeScript type syntax.
 *
 * Today's declarations hand TypeScript a tuple of signature strings, and the checker
 * parses Solidity with template-literal types each time a program is rebuilt. These
 * functions do that parsing once, at generation time. The mapping follows abitype's
 * default `Register` (address and bytes: 0x string, up to 48 bits: number, else bigint).
 */

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/** @param {string} name */
export const propertyKey = (name) => (IDENTIFIER.test(name) ? name : JSON.stringify(name))

const HEX = '`0x$' + '{string}`'
const FUNCTION_POINTER = '`0x$' + '{string}$' + '{string}`'

/** @param {string} type */
const scalar = (type) => {
	if (type === 'address') return HEX
	if (type === 'bool') return 'boolean'
	if (type === 'string') return 'string'
	if (type === 'function') return FUNCTION_POINTER
	const integer = /^u?int(\d*)$/.exec(type)
	if (integer) {
		const bits = integer[1] === '' ? 256 : Number(integer[1])
		if (bits < 8 || bits > 256 || bits % 8 !== 0) return 'unknown'
		return bits <= 48 ? 'number' : 'bigint'
	}
	const bytes = /^bytes(\d*)$/.exec(type)
	if (bytes && (bytes[1] === '' || (Number(bytes[1]) >= 1 && Number(bytes[1]) <= 32))) return HEX
	return 'unknown'
}

/**
 * @param {import('./humanReadable.js').AbiParam} param
 * @param {string} [type] - `param.type`, less any array suffixes already consumed
 * @returns {string}
 */
export const parameterType = (param, type = param.type) => {
	const array = /^(.*)\[(\d*)\]$/.exec(type)
	if (array) {
		const element = parameterType(param, array[1])
		if (array[2] === '') return `readonly (${element})[]`
		const length = Number(array[2])
		// abitype only models fixed lengths 1 to 99. Longer arrays are `unknown` there too.
		if (length < 1 || length > 99) return 'unknown'
		return `readonly [${Array(length).fill(element).join(', ')}]`
	}
	if (type !== 'tuple' || param.components === undefined) return scalar(type)
	const components = param.components
	if (components.length === 0) return '[]'
	if (components.every((component) => component.name)) {
		return `{ ${components.map((c) => `${propertyKey(/** @type {string} */ (c.name))}: ${parameterType(c)}`).join('; ')} }`
	}
	return `readonly [${components.map((c) => parameterType(c)).join(', ')}]`
}

/**
 * Argument tuple. Labels make editors show Solidity parameter names, and TypeScript
 * requires all elements to be labelled or none, so unnamed ones get a positional label.
 * @param {ReadonlyArray<import('./humanReadable.js').AbiParam> | undefined} params
 */
export const argumentsType = (params = []) =>
	`readonly [${params
		.map((param, i) => `${param.name && IDENTIFIER.test(param.name) ? param.name : `arg${i}`}: ${parameterType(param)}`)
		.join(', ')}]`

/** @param {ReadonlyArray<import('./humanReadable.js').AbiParam> | undefined} params @returns {string} */
const parameterLiterals = (params = []) =>
	`readonly [${params
		.map((param) => {
			let text = `{ readonly type: ${JSON.stringify(param.type)}`
			if (param.name) text += `; readonly name: ${JSON.stringify(param.name)}`
			if (param.indexed) text += '; readonly indexed: true'
			if (param.components !== undefined) text += `; readonly components: ${parameterLiterals(param.components)}`
			return `${text} }`
		})
		.join(', ')}]`

/**
 * The type that `ParseAbi` computes for one signature, as a literal.
 * @param {import('./humanReadable.js').AbiItem} item
 */
export const abiItemType = (item) => {
	const type = JSON.stringify(item.type)
	const mutability = JSON.stringify(item.stateMutability ?? 'nonpayable')
	switch (item.type) {
		case 'function':
			return `{ readonly name: ${JSON.stringify(item.name)}; readonly type: ${type}; readonly stateMutability: ${mutability}; readonly inputs: ${parameterLiterals(item.inputs)}; readonly outputs: ${parameterLiterals(item.outputs)} }`
		case 'event':
		case 'error':
			return `{ readonly name: ${JSON.stringify(item.name)}; readonly type: ${type}; readonly inputs: ${parameterLiterals(item.inputs)} }`
		case 'constructor':
			return `{ readonly type: ${type}; readonly stateMutability: ${mutability}; readonly inputs: ${parameterLiterals(item.inputs)} }`
		default:
			return `{ readonly type: ${type}; readonly stateMutability: ${mutability} }`
	}
}
