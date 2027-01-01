// ABI normalisation and formatting, matching what @tevm/runtime-rs prints for the same JSON ABI.

export class AbiError extends Error {
	name = 'AbiError'
}

const IDENTIFIER = /^[a-zA-Z$_][a-zA-Z0-9$_]*$/
const U64_MAX = 2n ** 64n - 1n
const MUTABILITY = new Set(['pure', 'view', 'nonpayable', 'payable'])

const fail = (message) => {
	throw new AbiError(message)
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

const identifier = (value, what) => {
	if (typeof value !== 'string' || (value !== '' && !IDENTIFIER.test(value))) {
		fail(`invalid ${what} ${JSON.stringify(value)}`)
	}
	return value
}

// Fixed array lengths are compared as integers of a stated width. A native parser that uses the pointer
// width instead accepts uint256[4294967296] on x64 and rejects it on ia32.
const arrayLength = (digits) => {
	const length = BigInt(digits)
	return length > 0n && length <= U64_MAX
}

/** Parses one type at `at` and returns the position after it, or -1. */
const typeEnd = (text, at, depth) => {
	if (depth > 16) return -1
	let i = at
	if (text.startsWith('tuple(', i)) i += 5
	if (text[i] === '(') {
		i++
		const spaces = () => {
			while (text[i] === ' ' || text[i] === '\t') i++
		}
		spaces()
		if (text[i] === ')') i++
		else {
			for (;;) {
				i = typeEnd(text, i, depth + 1)
				if (i === -1) return -1
				if (text[i] === ',') {
					i++
					spaces()
					if (text[i] === ')') break
				} else {
					spaces()
					break
				}
			}
			if (text[i] !== ')') return -1
			i++
		}
	} else {
		const word = /[a-zA-Z$_][a-zA-Z0-9$_]*(?:\.(?:[a-zA-Z$_][a-zA-Z0-9$_]*)?)?/y
		word.lastIndex = i
		if (!word.test(text)) return -1
		i = word.lastIndex
	}
	const size = /\[(\d*)\]/y
	for (;;) {
		size.lastIndex = i
		const match = size.exec(text)
		if (!match) return i
		if (match[1] !== '' && !arrayLength(match[1])) return -1
		i = size.lastIndex
	}
}

const isType = (text) => typeEnd(text, 0, 0) === text.length

const parameter = (value, isEventInput) => {
	if (!isObject(value)) fail('parameter must be an object')
	const { name = '', type, indexed = null, internalType = null, components = [] } = value
	identifier(name, 'parameter name')
	if (typeof type !== 'string') fail('parameter type must be a string')
	if (indexed !== null && typeof indexed !== 'boolean') fail('indexed must be a boolean')
	if (indexed !== null && !isEventInput) fail('indexed is only valid on event inputs')
	if (internalType !== null && typeof internalType !== 'string') fail('internalType must be a string')
	if (!Array.isArray(components)) fail('components must be an array')
	if (components.length === 0 ? !isType(type) : !type.startsWith('tuple')) {
		fail(`invalid parameter type ${JSON.stringify(type)}`)
	}
	// Keys are in the order the JSON form is printed.
	return {
		...(components.length > 0 && { components: components.map((c) => parameter(c, false)) }),
		...(isEventInput && { indexed: indexed ?? false }),
		...(internalType !== null && { internalType }),
		name,
		type,
	}
}

const parameters = (value, what, isEventInput = false) => {
	if (!Array.isArray(value)) fail(`${what} must be an array`)
	return value.map((v) => parameter(v, isEventInput))
}

const mutability = ({ stateMutability = null, payable = null, constant = null }) => {
	if (stateMutability !== null) {
		if (!MUTABILITY.has(stateMutability)) fail(`invalid stateMutability ${JSON.stringify(stateMutability)}`)
		return stateMutability
	}
	for (const flag of [payable, constant]) {
		if (flag !== null && typeof flag !== 'boolean') fail('payable and constant must be booleans')
	}
	if (payable && constant) fail('an item cannot be both payable and constant')
	return payable ? 'payable' : constant ? 'view' : 'nonpayable'
}

const byCodePoint = (a, b) => {
	const length = Math.min(a.length, b.length)
	for (let i = 0; i < length; i++) {
		const x = a.charCodeAt(i)
		const y = b.charCodeAt(i)
		if (x !== y) {
			// Surrogates sort above the rest of the basic plane, as they do in UTF-8.
			const isX = x >= 0xd800 && x <= 0xdfff
			const isY = y >= 0xd800 && y <= 0xdfff
			return isX === isY ? x - y : isX ? 1 : -1
		}
	}
	return a.length - b.length
}

export { byCodePoint }

/** Validates a JSON ABI and returns its items in canonical order with sorted keys. */
export const normalizeAbi = (abi) => {
	if (!Array.isArray(abi)) fail('ABI must be an array')
	const single = new Map()
	const named = { function: [], event: [], error: [] }
	for (const item of abi) {
		if (!isObject(item)) fail('ABI item must be an object')
		const { type } = item
		if (type === 'constructor' || type === 'fallback' || type === 'receive') {
			if (single.has(type)) fail(`duplicate ${type}`)
			const inputs = type === 'constructor' ? { inputs: parameters(item.inputs, 'inputs') } : {}
			single.set(type, { ...inputs, stateMutability: mutability(item), type })
		} else if (type === 'function') {
			named.function.push({
				inputs: parameters(item.inputs, 'inputs'),
				name: identifier(item.name, 'function name'),
				outputs: parameters(item.outputs, 'outputs'),
				stateMutability: mutability(item),
				type,
			})
		} else if (type === 'event') {
			if (typeof item.anonymous !== 'boolean') fail('event needs a boolean anonymous flag')
			named.event.push({
				anonymous: item.anonymous,
				inputs: parameters(item.inputs, 'inputs', true),
				name: identifier(item.name, 'event name'),
				type,
			})
		} else if (type === 'error') {
			named.error.push({
				inputs: parameters(item.inputs, 'inputs'),
				name: identifier(item.name, 'error name'),
				type,
			})
		} else {
			fail(`unknown ABI item type ${JSON.stringify(type)}`)
		}
	}
	const sorted = (items) => items.sort((a, b) => byCodePoint(a.name, b.name))
	return [
		...['constructor', 'fallback', 'receive'].filter((t) => single.has(t)).map((t) => single.get(t)),
		...sorted(named.function),
		...sorted(named.event),
		...sorted(named.error),
	]
}

const printType = ({ type, components = [] }) =>
	type.startsWith('tuple') ? `(${printParameters(components)})${type.slice(5)}` : type

const printParameters = (list) =>
	list.map((p) => `${printType(p)}${p.indexed ? ' indexed' : ''}${p.name ? ` ${p.name}` : ''}`).join(', ')

/** Prints one canonical item as a human-readable signature. */
export const printItem = (item) => {
	const payable = item.stateMutability === 'payable' ? ' payable' : ''
	switch (item.type) {
		case 'function': {
			const state = item.stateMutability === 'nonpayable' ? '' : ` ${item.stateMutability}`
			const outputs = item.outputs.length > 0 ? ` returns (${printParameters(item.outputs)})` : ''
			return `function ${item.name}(${printParameters(item.inputs)})${state}${outputs}`
		}
		case 'constructor':
			return `constructor(${printParameters(item.inputs)})${payable}`
		case 'fallback':
			return `fallback() external${payable}`
		case 'receive':
			return 'receive() external payable'
		default:
			return `${item.type} ${item.name}(${printParameters(item.inputs)})`
	}
}
