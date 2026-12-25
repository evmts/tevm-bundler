// Prints one module per contract map, byte for byte what generateRuntimeJs from @tevm/runtime-rs prints.
// Bytecode is copied from the source to the sink in fixed-size pieces and never becomes a string.

import { byCodePoint, normalizeAbi, printItem } from './abi.mjs'
import { readExactly } from './reader.mjs'

const RESERVED = new Set(
	(
		'arguments eval await break case catch class const continue debugger default delete do else enum export ' +
		'extends false finally for function if implements import in instanceof interface let new null package ' +
		'private protected public return static super switch this throw true try typeof var void while with yield ' +
		'artifacts createContract __proto__'
	).split(' '),
)
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u
const PACKAGES = new Set(['tevm/contract', '@tevm/contract'])
const FORMATS = new Set(['ts', 'cjs', 'mjs', 'dts'])

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const pretty = (value) => JSON.stringify(value, null, 2)

const utf8Hex = (text) => Array.from(encoder.encode(text), (b) => b.toString(16).padStart(2, '0')).join('')

const exportName = (name, contracts) => {
	if (IDENTIFIER.test(name) && !RESERVED.has(name)) return name
	let alias = `Tevm$${utf8Hex(name)}`
	while (contracts.has(alias)) alias += '$'
	return alias
}

const privateName = (prefix, name, used) => {
	let local = `${prefix}${name}`
	while (used.has(local)) local += '$'
	used.add(local)
	return local
}

/** Collects output and passes it on in window-sized pieces. */
class Output {
	constructor(source, sink, windowBytes) {
		this.source = source
		this.sink = sink
		this.buf = new Uint8Array(windowBytes)
		this.used = 0
	}

	flush() {
		if (this.used > 0) this.sink(this.buf.subarray(0, this.used))
		this.used = 0
	}

	text(text) {
		// Each UTF-16 unit needs at most three bytes.
		if (text.length * 3 > this.buf.length - this.used) {
			this.flush()
			if (text.length * 3 > this.buf.length) {
				this.sink(encoder.encode(text))
				return
			}
		}
		this.used += encoder.encodeInto(text, this.buf.subarray(this.used)).written
	}

	hex(code) {
		this.text('0x')
		if ('literal' in code) return this.text(code.literal)
		let at = code.start
		while (at < code.end) {
			if (this.used === this.buf.length) this.flush()
			const size = Math.min(this.buf.length - this.used, code.end - at)
			const piece = this.buf.subarray(this.used, this.used + size)
			readExactly(this.source, at, piece)
			// 'A'-'F' differ from 'a'-'f' by one bit, which digits already have set.
			if (code.upper) for (let i = 0; i < size; i++) piece[i] |= 0x20
			this.used += size
			at += size
		}
	}
}

const loadAbi = (source, { name, abi }) => {
	if (abi === null) return { signatures: [], json: null }
	let parsed
	try {
		parsed = JSON.parse(decoder.decode(readExactly(source, abi.start, new Uint8Array(abi.end - abi.start))))
	} catch (cause) {
		throw new Error(`contract ${JSON.stringify(name)} has an invalid ABI: ${cause.message}`)
	}
	let items
	try {
		items = normalizeAbi(parsed)
	} catch (cause) {
		throw new Error(`contract ${JSON.stringify(name)} has an invalid ABI: ${cause.message}`)
	}
	// Signatures cannot express the anonymous flag, so those contracts also keep their JSON ABI.
	const anonymous = items.some((item) => item.type === 'event' && item.anonymous)
	return { signatures: items.map(printItem), json: anonymous ? items : null }
}

const indent = (text) => text.replace(/\n/g, '\n  ')

/**
 * Writes the module for `contracts` (from readContracts or one file of readProject) to `sink(bytes)`.
 * Every ABI is validated before the first byte is written.
 */
export const emitModule = (source, contracts, options, sink) => {
	const { format, includeBytecode = false, contractPackage = '@tevm/contract', windowBytes = 1 << 18 } = options
	if (!FORMATS.has(format)) throw new Error(`Invalid module type: ${format}`)
	if (!PACKAGES.has(contractPackage)) throw new Error(`Invalid contract package: ${contractPackage}`)
	const out = new Output(source, sink, Math.max(windowBytes, 64))
	if (contracts.size === 0) {
		out.text('// No contracts found in the solc output')
		return out.flush()
	}

	const isDts = format === 'dts'
	const list = [...contracts.values()].sort((a, b) => byCodePoint(a.name, b.name))
	const items = list.map((entry) => ({
		name: entry.name,
		binding: exportName(entry.name, contracts),
		bytecode: includeBytecode ? entry.bytecode : null,
		deployedBytecode: includeBytecode ? entry.deployedBytecode : null,
		...loadAbi(source, entry),
	}))
	const used = new Set(items.map(({ binding }) => binding))
	const contractType = isDts && used.has('Contract') ? privateName('_', 'ContractType', used) : 'Contract'
	for (const item of items) item.local = privateName('_', item.binding, used)

	if (format === 'cjs') out.text(`const { createContract } = require('${contractPackage}');\n\n`)
	else if (isDts) {
		const alias = contractType === 'Contract' ? '' : ` as ${contractType}`
		out.text(`import type { Contract${alias} } from '${contractPackage}';\n\n`)
	} else out.text(`import { createContract } from '${contractPackage}';\n\n`)

	if (isDts) emitDeclarations(out, items, contractType)
	else emitValues(out, items, format)
	out.flush()
}

const emitValues = (out, items, format) => {
	const exported = format === 'cjs' ? 'module.exports.' : 'export const '
	const assertion = format === 'ts' ? ' as const' : ''

	// The artifact lists its fields in declaration order. An argument that carries a JSON ABI is sorted.
	const object = ({ name, bytecode, deployedBytecode, signatures, json }, isArgument) => {
		const fields = []
		if (bytecode) fields.push(['bytecode', () => quotedHex(out, bytecode)])
		if (deployedBytecode) fields.push(['deployedBytecode', () => quotedHex(out, deployedBytecode)])
		fields.push(['name', () => out.text(JSON.stringify(name))])
		const abi = ['abi', () => out.text(indent(pretty(json)))]
		if (json && isArgument) fields.unshift(abi)
		else {
			fields.push(['humanReadableAbi', () => out.text(indent(pretty(signatures)))])
			if (json) fields.push(abi)
		}
		fields.forEach(([key, value], i) => {
			out.text(`${i === 0 ? '{' : ','}\n  "${key}": `)
			value()
		})
		out.text('\n}')
	}

	for (const item of items) {
		const { binding, local, json } = item
		out.text(`const ${local} = `)
		object(item, true)
		out.text(
			`${assertion};\n\n/**\n * Contract implementation for ${binding}\n` +
				' * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation\n */\n',
		)
		out.text(
			json && format === 'ts'
				? `${exported}${binding} = { ...createContract(${local}), abi: ${local}.abi };\n\n`
				: `${exported}${binding} = createContract(${local});\n\n`,
		)
	}
	out.text(`${exported}artifacts = {\n`)
	items.forEach((item, i) => {
		const key = JSON.stringify(item.name)
		// A computed key keeps __proto__ an ordinary property.
		out.text(`${i === 0 ? '' : ',\n'}  ${item.name === '__proto__' ? `[${key}]` : key}: `)
		object(item, false)
	})
	out.text(`\n}${assertion};\n`)
}

const quotedHex = (out, code) => {
	out.text('"')
	out.hex(code)
	out.text('"')
}

const emitDeclarations = (out, items, contractType) => {
	for (const { name, binding, local, signatures, json, bytecode, deployedBytecode } of items) {
		out.text(
			`declare const ${local}: {\n  readonly name: ${JSON.stringify(name)};\n` +
				`  readonly humanReadableAbi: readonly ${JSON.stringify(signatures)};\n`,
		)
		const types = Object.entries({ bytecode, deployedBytecode }).map(([field, code]) => {
			if (!code) return 'undefined'
			out.text(`  readonly ${field}: `)
			quotedHex(out, code)
			out.text(';\n')
			return `typeof ${local}.${field}`
		})
		if (json) out.text(`  readonly abi: readonly ${JSON.stringify(json)};\n`)
		const type =
			`${contractType}<\n  typeof ${local}.name,\n  typeof ${local}.humanReadableAbi,\n  undefined,\n` +
			`  ${types[0]},\n  ${types[1]},\n  undefined\n>`
		const declared = json ? `Omit<${type}, "abi"> & { abi: typeof ${local}.abi }` : type
		out.text(`};\nexport const ${binding}: ${declared};\n\n`)
	}
	const entries = items.map(({ name, local }) => `  ${JSON.stringify(name)}: typeof ${local};`)
	out.text(`export const artifacts: {\n${entries.join('\n')}\n};\n`)
}
