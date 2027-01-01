'use strict'

/**
 * Resolved contract modules: a drop-in for `generateRuntimeJs` from `@tevm/runtime-rs`.
 *
 * The published design describes a contract to TypeScript as a list of human-readable signature
 * strings and lets every consumer's checker parse them again, on every edit. solc already knows the
 * answer, so this generator writes the finished types instead. It is one dependency-free CommonJS
 * file, so it has no platform package, libc baseline or loader to get wrong.
 */

const PACKAGES = ['tevm/contract', '@tevm/contract']
const MODULE_TYPES = ['ts', 'cjs', 'mjs', 'dts']
const DOCS = '@see [contract docs](https://tevm.sh/learn/contracts/) for more documentation'
const HEX = '`0x$' + '{string}`'

const invalid = (message) => Object.assign(new Error(message), { code: 'InvalidArg' })
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const own = (object, key) => (isObject(object) && Object.hasOwn(object, key) ? object[key] : undefined)
const literal = (value) =>
	JSON.stringify(value)
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')
const pretty = (value) =>
	JSON.stringify(value, null, 2)
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')

/** Orders names by code point, which is the UTF-8 byte order the Rust crate sorts by. */
const compareNames = (a, b) => {
	const left = Array.from(a)
	const right = Array.from(b)
	for (let i = 0; i < left.length && i < right.length; i++) {
		const difference = left[i].codePointAt(0) - right[i].codePointAt(0)
		if (difference !== 0) return difference
	}
	return left.length - right.length
}

// ---------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------

const ITEM_ORDER = ['constructor', 'fallback', 'receive', 'function', 'event', 'error']
const MUTABILITY = ['pure', 'view', 'nonpayable', 'payable']

const readParameters = (value, where, isEvent) => {
	if (value === undefined || value === null) return []
	if (!Array.isArray(value)) throw invalid(`${where} must be an array`)
	return value.map((parameter, i) => {
		const at = `${where}[${i}]`
		const type = own(parameter, 'type')
		if (typeof type !== 'string' || type === '') throw invalid(`${at}.type must be a string`)
		const name = own(parameter, 'name')
		if (name !== undefined && name !== null && typeof name !== 'string') throw invalid(`${at}.name must be a string`)
		const result = { type }
		if (name) result.name = name
		if (isEvent && own(parameter, 'indexed') === true) result.indexed = true
		if (/^tuple(\[\d*\])*$/.test(type))
			result.components = readParameters(own(parameter, 'components'), `${at}.components`)
		return result
	})
}

/** Validates and normalises an ABI to the shape abitype's `parseAbi` produces, plus `anonymous`. */
const readAbi = (abi, where) => {
	if (abi === undefined || abi === null) return []
	if (!Array.isArray(abi)) throw invalid(`${where} must be an array`)
	const items = abi.map((item, i) => {
		const at = `${where}[${i}]`
		const type = own(item, 'type') === undefined ? 'function' : own(item, 'type')
		if (!ITEM_ORDER.includes(type)) throw invalid(`${at}.type is not a known ABI item type`)
		const result = {}
		if (type === 'function' || type === 'event' || type === 'error') {
			result.name = own(item, 'name')
			if (typeof result.name !== 'string') throw invalid(`${at}.name must be a string`)
		}
		result.type = type
		if (type !== 'event' && type !== 'error') {
			// Compilers before 0.4.16 wrote `constant` and `payable` in place of `stateMutability`.
			const mutability =
				own(item, 'stateMutability') ||
				(type === 'receive' || own(item, 'payable') === true
					? 'payable'
					: own(item, 'constant') === true
						? 'view'
						: 'nonpayable')
			if (!MUTABILITY.includes(mutability)) throw invalid(`${at}.stateMutability is not valid`)
			result.stateMutability = mutability
		}
		if (type !== 'fallback' && type !== 'receive') {
			result.inputs = readParameters(own(item, 'inputs'), `${at}.inputs`, type === 'event')
		}
		if (type === 'function') result.outputs = readParameters(own(item, 'outputs'), `${at}.outputs`)
		if (type === 'event' && own(item, 'anonymous') === true) result.anonymous = true
		return result
	})
	return items
		.map((item, i) => ({ item, i }))
		.sort(
			(a, b) =>
				ITEM_ORDER.indexOf(a.item.type) - ITEM_ORDER.indexOf(b.item.type) ||
				compareNames(a.item.name || '', b.item.name || '') ||
				a.i - b.i,
		)
		.map(({ item }) => item)
}

/** Unlinked bytecode still holds library placeholders, cannot be deployed, and is left out. */
const readBytecode = (evm, field, where) => {
	const object = own(own(evm, field), 'object')
	if (object === undefined || object === null) return undefined
	if (typeof object !== 'string') throw invalid(`${where}.evm.${field}.object must be a string`)
	const digits = object.replace(/^0x/, '')
	return /^([0-9a-f]{2})*$/i.test(digits) ? `0x${digits.toLowerCase()}` : undefined
}

const readContracts = (source, includeBytecode) => {
	let input = source
	if (typeof source === 'string') {
		try {
			input = JSON.parse(source)
		} catch (error) {
			throw invalid(`Invalid contracts JSON: ${error.message}`)
		}
	}
	const entries = Array.isArray(input) ? input : isObject(input) ? Object.entries(input) : undefined
	if (entries === undefined) throw invalid('Contracts must be an object or a list of [name, contract] pairs')
	const contracts = new Map()
	for (const entry of entries) {
		if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !isObject(entry[1])) {
			throw invalid('Contracts must be an object or a list of [name, contract] pairs')
		}
		const [name, contract] = entry
		const where = `contracts[${JSON.stringify(name)}]`
		const abi = readAbi(contract.abi, `${where}.abi`)
		contracts.set(name, {
			name,
			abi,
			signatures: abi.map(formatItem),
			lossless: abi.every(survivesParsing),
			bytecode: includeBytecode ? readBytecode(contract.evm, 'bytecode', where) : undefined,
			deployedBytecode: includeBytecode ? readBytecode(contract.evm, 'deployedBytecode', where) : undefined,
			userdoc: contract.userdoc,
			devdoc: contract.devdoc,
		})
	}
	return Array.from(contracts.values()).sort((a, b) => compareNames(a.name, b.name))
}

// ---------------------------------------------------------------------------------------------
// Human-readable signatures
// ---------------------------------------------------------------------------------------------

const formatType = ({ type, components }) =>
	components ? `(${components.map(formatParameter).join(', ')})${type.slice('tuple'.length)}` : type

const formatParameter = (parameter) =>
	`${formatType(parameter)}${parameter.indexed ? ' indexed' : ''}${parameter.name ? ` ${parameter.name}` : ''}`

const formatItem = ({ type, name, inputs, outputs, stateMutability }) => {
	if (type === 'receive') return 'receive() external payable'
	const payable = stateMutability === 'payable' ? ' payable' : ''
	if (type === 'fallback') return `fallback() external${payable}`
	const parameters = `(${inputs.map(formatParameter).join(', ')})`
	if (type === 'constructor') return `constructor${parameters}${payable}`
	if (type !== 'function') return `${type} ${name}${parameters}`
	const mutability = stateMutability === 'nonpayable' ? '' : ` ${stateMutability}`
	const returns = outputs.length > 0 ? ` returns (${outputs.map(formatParameter).join(', ')})` : ''
	return `function ${name}${parameters}${mutability}${returns}`
}

/** The ABI-encoding signature that keys NatSpec `methods`, such as `f((uint256,bytes)[])`. */
const canonicalSignature = ({ name, inputs }) => {
	const canonical = ({ type, components }) =>
		components ? `(${components.map(canonical).join(',')})${type.slice('tuple'.length)}` : type
	return `${name}(${inputs.map(canonical).join(',')})`
}

const IDENTIFIER = /^[a-zA-Z$_][a-zA-Z0-9$_]*$/
const ELEMENTARY = /^(address|bool|string|function|bytes([1-9]|[12]\d|3[0-2])?|u?int(\d+)?)$/
/**
 * Names that `parseAbi` refuses although solc accepts at least some of them (`error`, `tuple`,
 * `defined`). A contract that uses one would throw while its generated module is being imported.
 */
const REFUSED_NAMES = new Set(
	(
		'address after alias anonymous apply auto bool byte calldata case catch constant copyof default defined error ' +
		'event external false final function immutable implements in indexed inline internal let mapping match memory ' +
		'mutable null of override partial private promise public pure reference relocatable return returns sizeof static ' +
		'storage string struct super supports switch this true try tuple typedef typeof var view virtual'
	).split(' '),
)

const parameterSurvives = ({ type, name, components }) =>
	(name === undefined || (IDENTIFIER.test(name) && !REFUSED_NAMES.has(name) && !ELEMENTARY.test(name))) &&
	(components
		? components.length > 0 && components.every(parameterSurvives)
		: ELEMENTARY.test(type.replace(/(\[\d*\])+$/, '')))

/** Whether the kernel can rebuild this item from its human-readable signature alone. */
const survivesParsing = (item) =>
	!item.anonymous &&
	(item.name === undefined || IDENTIFIER.test(item.name)) &&
	(item.inputs || []).every(parameterSurvives) &&
	(item.outputs || []).every(parameterSurvives)

// ---------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------

const BINDING = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u
// Names a strict-mode module cannot bind, then names the generated module uses itself.
const RESERVED = new Set(
	(
		'arguments eval await break case catch class const continue debugger default delete do else enum export extends ' +
		'false finally for function if implements import in instanceof interface let new null package private protected ' +
		'public return static super switch this throw true try typeof var void while with yield ' +
		'artifacts createContract __proto__'
	).split(' '),
)

/** Same public names as the Rust crate: usable names are kept, others are hex-encoded reversibly. */
const exportName = (name, names) => {
	if (BINDING.test(name) && !RESERVED.has(name)) return name
	const bytes = encodeURIComponent(name.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')).replace(
		/%([0-9A-F]{2})|[^%]/g,
		(match, hex) => (hex ? hex.toLowerCase() : match.charCodeAt(0).toString(16)),
	)
	let alias = `Tevm$${bytes}`
	while (names.has(alias)) alias += '$'
	return alias
}

const claim = (base, used) => {
	let name = base
	while (used.has(name)) name += '$'
	used.add(name)
	return name
}

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

const ARRAY = /^(.*)\[(\d*)\]$/

/** The TypeScript type of a value, following abitype's `AbiParameterToPrimitiveType`. */
const primitive = ({ type, components }, $) => {
	const array = ARRAY.exec(type)
	if (array) {
		const element = primitive({ type: array[1], components }, $)
		if (array[2] === '') return `readonly ${/^(readonly |")/.test(element) ? `(${element})` : element}[]`
		const length = Number(array[2])
		// abitype gives up on fixed arrays of 100 or more elements; so does this, to keep types equal.
		return length > 0 && length < 100 ? `readonly [${new Array(length).fill(element).join(', ')}]` : 'unknown'
	}
	if (components) {
		if (components.length === 0) return '[]'
		return components.every(({ name }) => name)
			? `{ ${components.map((c) => `${literal(c.name)}: ${primitive(c, $)}`).join('; ')} }`
			: `readonly [${components.map((c) => primitive(c, $)).join(', ')}]`
	}
	if (type === 'address') return `${$.primitives}[0]`
	if (type === 'bool') return 'boolean'
	if (type === 'string') return 'string'
	if (type === 'function') return `\`\${${$.primitives}[0]}\${string}\``
	if (/^bytes\d*$/.test(type)) return `${$.primitives}[3]`
	const integer = /^u?int(\d+)$/.exec(type)
	if (integer) return `${$.primitives}[${Number(integer[1]) > 48 ? 1 : 2}]`
	return 'unknown'
}

const parameterType = ({ type, name, indexed, components }) =>
	`{ readonly type: ${literal(type)}${name ? `; readonly name: ${literal(name)}` : ''}${indexed ? '; readonly indexed: true' : ''}${
		components ? `; readonly components: ${parametersType(components)}` : ''
	} }`

const parametersType = (parameters) => `readonly [${parameters.map(parameterType).join(', ')}]`

const itemType = (item) => {
	const fields = []
	for (const key of ['name', 'type', 'stateMutability']) {
		if (item[key] !== undefined) fields.push(`readonly ${key}: ${literal(item[key])}`)
	}
	if (item.anonymous) fields.push('readonly anonymous: true')
	for (const key of ['inputs', 'outputs']) {
		if (item[key] !== undefined) fields.push(`readonly ${key}: ${parametersType(item[key])}`)
	}
	return `{ ${fields.join('; ')} }`
}

const comment = (lines, indent) => {
	const text = lines
		.filter((line) => typeof line === 'string' && line !== '')
		.map((line) =>
			line
				.replace(/\*\//g, '*\\/')
				.split(/\r\n|[\n\r\u2028\u2029]/)
				.join(`\n${indent} * `),
		)
	return text.length > 0 ? `${indent}/**\n${text.map((line) => `${indent} * ${line}\n`).join('')}${indent} */\n` : ''
}

const itemDocs = ({ userdoc, devdoc }, section, items) =>
	items.reduce((lines, item) => {
		const key = canonicalSignature(item)
		const find = (docs) => {
			const entry = own(own(docs, section), key)
			return Array.isArray(entry) ? entry[0] : entry
		}
		const dev = find(devdoc)
		const tags = (tag, values) =>
			isObject(values) ? Object.entries(values).map(([name, text]) => `@${tag} ${name} ${text}`) : []
		return lines.concat(
			own(find(userdoc), 'notice'),
			own(dev, 'details'),
			`\`\`\`solidity\n${formatItem(item)}\n\`\`\``,
			tags('param', own(dev, 'params')),
			tags('returns', own(dev, 'returns')),
		)
	}, [])

const groupByName = (items) => {
	const groups = new Map()
	for (const entry of items) {
		const group = groups.get(entry.item.name)
		if (group) group.push(entry)
		else groups.set(entry.item.name, [entry])
	}
	return Array.from(groups.values())
}

const objectType = (members, indent) => (members.length > 0 ? `{\n${members.join('')}${indent}}` : '{}')

/**
 * One `read` or `write` member. Each Solidity overload gets a signature with its real parameter
 * names, for editors. The last signature is the kernel's own rest-tuple form: it is the one
 * `Parameters`, inference and assignment to a kernel `Contract` type look at.
 */
const methodType = (contract, group, $) => {
	const name = literal(group[0].item.name)
	const items = group.map(({ i }) => `${$.abi}[${i}]`).join(' | ')
	const signatures = group.map(({ i }) => `${$.human}[${i}]`).join(' | ')
	const result = (args) => `${$.call}<${name}, ${items}, ${signatures}, ${$.errors}, ${args}> & ${$.at}<A, C>`
	const types = group.map(({ item }) => item.inputs.map((parameter) => primitive(parameter, $)))
	const lines = group.map(({ item: { inputs } }, overload) => {
		if (inputs.length === 0) return ''
		const generics = types[overload].map((type, i) => `T${i} extends ${type}`).join(', ')
		const parameters = inputs.map(({ name: label }, i) => {
			const usable =
				label && BINDING.test(label) && !RESERVED.has(label) && inputs.findIndex((p) => p.name === label) === i
			return `${usable ? label : `arg${i}`}: T${i}`
		})
		return `      <${generics}>(${parameters.join(', ')}): ${result(`[${inputs.map((_, i) => `T${i}`).join(', ')}]`)};\n`
	})
	const tuples = types.map((list) => `readonly [${list.join(', ')}]`).join(' | ')
	const rest = `${types.length > 1 ? `(${tuples})` : tuples} & any[]`
	lines.push(`      <T extends ${rest} = ${rest}>(...args: T): ${result('T')};\n`)
	const docs = comment(
		itemDocs(
			contract,
			'methods',
			group.map(({ item }) => item),
		),
		'    ',
	)
	return `${docs}    ${name}: {\n${lines.join('')}    } & ${$.meta}<${name}, ${items}, ${signatures}> & ${$.at}<A, C>;\n`
}

const contractType = (contract, package_, $) => {
	const { name, abi, signatures } = contract
	const indexed = abi.map((item, i) => ({ item, i }))
	const functions = indexed.filter(({ item }) => item.type === 'function')
	const isRead = ({ item }) => item.stateMutability === 'view' || item.stateMutability === 'pure'
	const methods = (entries) =>
		objectType(
			groupByName(entries).map((group) => methodType(contract, group, $)),
			'  ',
		)
	const errors = indexed.filter(({ item }) => item.type === 'error').map(({ i }) => `${$.abi}[${i}]`)
	const events = groupByName(indexed.filter(({ item }) => item.type === 'event')).map((group) => {
		const docs = comment(
			itemDocs(
				contract,
				'events',
				group.map(({ item }) => item),
			),
			'    ',
		)
		return `${docs}    ${literal(group[0].item.name)}: ${$.kernel}<A, C>['events'][${literal(group[0].item.name)}];\n`
	})
	const init = contract.bytecode === undefined ? 'undefined' : HEX
	const deployed = contract.deployedBytecode === undefined ? 'undefined' : HEX
	const list = (types) =>
		types.length > 0 ? `readonly [\n${types.map((type) => `  ${type},\n`).join('')}]` : 'readonly []'
	return [
		`type ${$.abi} = ${list(abi.map(itemType))};\n`,
		`type ${$.human} = ${list(signatures.map(literal))};\n`,
		`type ${$.errors} = ${errors.length > 0 ? errors.join(' | ') : 'never'};\n`,
		`type ${$.kernel}<A extends ${HEX} | undefined, C extends ${HEX} | undefined> = ${package_}<${literal(name)}, ${$.abi}, A, ${init}, ${deployed}, C>;\n`,
		`type ${$.type}<A extends ${HEX} | undefined, C extends ${HEX} | undefined> = {\n`,
		`  address: A;\n  abi: ${$.abi};\n  code: C;\n  bytecode: ${init};\n  deployedBytecode: ${deployed};\n`,
		`  humanReadableAbi: ${$.human};\n  name?: ${literal(name)};\n`,
		`  events: ${objectType(events, '  ')};\n`,
		`  read: ${methods(functions.filter(isRead))};\n`,
		`  write: ${methods(functions.filter((entry) => !isRead(entry)))};\n`,
		`  deploy: ${$.kernel}<A, C>['deploy'];\n`,
		`  withAddress: <T extends ${HEX}>(address: T) => ${$.type}<T, C>;\n`,
		`  withCode: (encodedBytecode: ${HEX}) => ${$.type}<A, ${HEX}>;\n};\n`,
	].join('')
}

/** Types shared by every contract in the module. */
const sharedTypes = (package_, $) =>
	[
		// Asking the kernel for these keeps abitype `Register` overrides working. It has to go through
		// a method: `deploy` is typed by viem, which may carry its own copy of abitype. This one short
		// parse is most of what is left to pay, and an alias is instantiated once per program.
		`type ${$.primitives} = Parameters<${package_}<string, readonly ["function _(address,uint256,uint8,bytes) view"]>['read']['_']>;\n`,
		`type ${$.at}<A, C> = (C extends undefined ? {} : { code: C }) & (A extends undefined ? {} : { address: A; to: A });\n`,
		`type ${$.meta}<N, I, S> = { functionName: N; humanReadableAbi: [S]; abi: readonly [I] };\n`,
		`type ${$.call}<N, I, S, E, T extends readonly unknown[]> = { functionName: N; humanReadableAbi: [S]; abi: readonly [I, ...(I | E)[]] } & (T['length'] extends 0 ? {} : { args: T });\n\n`,
	].join('')

// ---------------------------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------------------------

/** What `createContract` receives, and what the `artifacts` export exposes. */
const runtimeValue = ({ name, abi, signatures, lossless, bytecode, deployedBytecode }) => ({
	...(bytecode === undefined ? {} : { bytecode }),
	...(deployedBytecode === undefined ? {} : { deployedBytecode }),
	name,
	humanReadableAbi: signatures,
	...(lossless ? {} : { abi }),
})

/**
 * Generates the module for a set of compiled contracts.
 *
 * @param {string | Record<string, unknown> | Array<[string, unknown]>} contracts
 * @param {string} moduleType
 * @param {boolean} includeBytecode
 * @param {string} contractPackage
 * @returns {string}
 */
const generateRuntimeJs = (contracts, moduleType, includeBytecode, contractPackage) => {
	const parsed = readContracts(contracts, includeBytecode === true)
	const kind = String(moduleType).toLowerCase()
	if (!MODULE_TYPES.includes(kind)) throw invalid(`Invalid module type: ${kind}`)
	if (!PACKAGES.includes(contractPackage)) throw invalid(`Invalid contract package: ${contractPackage}`)
	if (parsed.length === 0) return '// No contracts found in the solc output'

	const names = new Set(parsed.map(({ name }) => name))
	const exported = new Map(parsed.map(({ name }) => [name, exportName(name, names)]))
	const used = new Set(exported.values())
	used.add('artifacts')
	used.add('createContract')

	const typed = kind === 'dts' || kind === 'ts'
	const kernelImport = typed ? claim('Contract', used) : ''
	const typeImport = kernelImport === 'Contract' ? 'Contract' : `Contract as ${kernelImport}`
	const shared = {}
	if (typed) {
		for (const [key, base] of [
			['primitives', '$Primitives'],
			['at', '$At'],
			['meta', '$Meta'],
			['call', '$Call'],
		]) {
			shared[key] = claim(base, used)
		}
	}

	const output = []
	if (kind === 'cjs') output.push(`const { createContract } = require('${contractPackage}');\n\n`)
	else if (kind === 'mjs') output.push(`import { createContract } from '${contractPackage}';\n\n`)
	else if (kind === 'ts') output.push(`import { createContract } from '${contractPackage}';\n`)
	if (typed)
		output.push(`import type { ${typeImport} } from '${contractPackage}';\n\n`, sharedTypes(kernelImport, shared))

	const entries = []
	for (const contract of parsed) {
		const name = exported.get(contract.name)
		const local = claim(`_${name}`, used)
		const notice = own(contract.userdoc, 'notice')
		const docs = comment([notice, own(contract.devdoc, 'details'), DOCS], '')
		// A computed key keeps `__proto__` an ordinary own property.
		const key = contract.name === '__proto__' && kind !== 'dts' ? '["__proto__"]' : literal(contract.name)
		const $ = { ...shared }
		if (typed) {
			for (const [id, suffix] of [
				['abi', 'Abi'],
				['human', 'Human'],
				['errors', 'Errors'],
				['kernel', 'Kernel'],
				['type', 'Contract'],
			]) {
				$[id] = claim(`${local}$${suffix}`, used)
			}
			output.push(contractType(contract, kernelImport, $), '\n')
		}
		if (kind === 'dts') {
			output.push(`${docs}export declare const ${name}: ${$.type}<undefined, undefined>;\n\n`)
			const fields = [`readonly name: ${literal(contract.name)}`, `readonly humanReadableAbi: ${$.human}`]
			if (contract.bytecode !== undefined) fields.push(`readonly bytecode: ${HEX}`)
			if (contract.deployedBytecode !== undefined) fields.push(`readonly deployedBytecode: ${HEX}`)
			if (!contract.lossless) fields.push(`readonly abi: ${$.abi}`)
			entries.push(`  ${key}: { ${fields.join('; ')} };`)
			continue
		}
		const value = runtimeValue(contract)
		output.push(`const ${local} = ${pretty(value)}${kind === 'ts' ? ' as const' : ''};\n\n`)
		// The kernel takes one ABI form. JSON is used only where the strings would not survive.
		const argument = contract.lossless
			? local
			: `{ ${['bytecode', 'deployedBytecode', 'name', 'abi']
					.filter((field) => value[field] !== undefined)
					.map((field) => `${field}: ${local}.${field}`)
					.join(', ')} }`
		const create = (callee) => `/* @__PURE__ */ ${callee}(${argument})`
		if (kind === 'cjs') output.push(`${docs}module.exports.${name} = ${create('createContract')};\n\n`)
		else if (kind === 'mjs') output.push(`${docs}export const ${name} = ${create('createContract')};\n\n`)
		else {
			// The cast stops the checker from inferring the slow type only to throw it away.
			output.push(
				`${docs}export const ${name} = ${create('(createContract as any)')} as ${$.type}<undefined, undefined>;\n\n`,
			)
		}
		entries.push(`  ${key}: ${local}`)
	}

	// Without `export {}` a declaration file exports every top-level name, helper types included.
	if (kind === 'dts') output.push(`export declare const artifacts: {\n${entries.join('\n')}\n};\n\nexport {};\n`)
	else {
		output.push(
			`${kind === 'cjs' ? 'module.exports.' : 'export const '}artifacts = {\n${entries.join(',\n')}\n}${kind === 'ts' ? ' as const' : ''};\n`,
		)
	}
	return output.join('')
}

module.exports.generateRuntimeJs = generateRuntimeJs
