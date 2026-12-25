/**
 * Builds the part of a solc artifact that a generated module contains: `abi` and `userdoc`,
 * with solc's ordering and key order.
 */
import { keccak_256 } from '@noble/hashes/sha3.js'
import { Unsupported } from './lexer.mjs'
import { inheritTags, noticeOf, parseTags } from './natspec.mjs'
import { byteOrder } from './program.mjs'
import { usageOf } from './usage.mjs'

/** @typedef {import('./parser.mjs').Node} Node */
/** @typedef {import('./program.mjs').Type} Type */
/** @typedef {import('./program.mjs').Program} Program */
/** @typedef {{ name: string, type: Type }} Parameter */
/** @typedef {{ decl: Node, name: string, inputs: Parameter[], outputs: Parameter[], mutability: string, signature: string, storage: boolean }} External */

const encoder = new TextEncoder()
/** @type {Map<string, number>} */
const selectors = new Map()
/** First four bytes of the Keccak-256 hash, which is how solc orders overloads. @param {string} signature */
const selectorOf = (signature) => {
	let selector = selectors.get(signature)
	if (selector === undefined) {
		const [a, b, c, d] = keccak_256(encoder.encode(signature))
		selector = (((a ?? 0) << 24) | ((b ?? 0) << 16) | ((c ?? 0) << 8) | (d ?? 0)) >>> 0
		selectors.set(signature, selector)
	}
	return selector
}

export class InterfaceBuilder {
	/** @param {Program} program */
	constructor(program) {
		this.program = program
		/** @type {Map<Node, Map<string, string[]>>} */
		this.tags = new Map()
		/** @type {Map<Node, Map<string, Node[]>>} */
		this.overridables = new Map()
	}

	/** @param {Node[]} params @param {Node} decl @returns {Parameter[]} */
	parameters(params, decl) {
		const scope = this.program.scopeOf(decl)
		return params.map((p) => ({ name: p.name, type: this.program.resolveType(p.type, scope) }))
	}
	/** @param {Node} decl @param {boolean} library @returns {External} */
	external(decl, library) {
		const isVariable = decl.t === 'Variable'
		const { inputs, outputs } = isVariable
			? this.program.getter(decl)
			: { inputs: this.parameters(decl.params, decl), outputs: this.parameters(decl.returns, decl) }
		const inStorage = (/** @type {number} */ i) => !isVariable && library && decl.params[i].location === 'storage'
		const types = inputs.map(
			(input, i) =>
				(input.type.k === 'mapping'
					? mappingName(this.program, input.type)
					: this.program.signatureType(input.type, library)) + (inStorage(i) ? ' storage' : ''),
		)
		return {
			decl,
			name: decl.name,
			inputs,
			outputs,
			mutability: isVariable ? 'view' : decl.mutability,
			signature: `${decl.name}(${types.join(',')})`,
			storage: library && !isVariable && [...decl.params, ...decl.returns].some((p) => p.location === 'storage'),
		}
	}
	/** External functions and getters, most derived first. @param {Node} contract */
	externals(contract) {
		/** @type {Map<string, External>} */
		const found = new Map()
		for (const base of this.program.linearize(contract)) {
			const library = base.kind === 'library'
			for (const kind of ['Function', 'Variable']) {
				for (const member of base.members) {
					if (member.t !== kind || (kind === 'Function' && member.kind !== 'function')) continue
					if (member.visibility !== 'public' && member.visibility !== 'external') continue
					const external = this.external(member, library)
					if (!found.has(external.signature)) found.set(external.signature, external)
				}
			}
		}
		return [...found.values()]
	}

	// ABI

	/** @param {string} name @param {Type} type @param {boolean} library @returns {Record<string, any>} */
	parameter(name, type, library) {
		const { type: abiName, components } = this.abiType(type, library)
		const internalType = this.program.internalName(type)
		return components ? { components, internalType, name, type: abiName } : { internalType, name, type: abiName }
	}
	/** @param {Type} type @param {boolean} library @returns {{ type: string, components?: any[] }} */
	abiType(type, library) {
		if (type.k === 'array') {
			const base = this.abiType(type.base, library)
			return { ...base, type: `${base.type}[${type.length ?? ''}]` }
		}
		if (type.k === 'struct') {
			return {
				type: 'tuple',
				components: this.program.fields(type).map((f) => this.parameter(f.name, f.type, library)),
			}
		}
		return { type: this.program.signatureType(type, library) }
	}
	/** @param {Parameter[]} params @param {boolean} library */
	list(params, library) {
		return params.map((p) => this.parameter(p.name, p.type, library))
	}

	/**
	 * The artifact solc would produce for a contract when asked for `abi` and `userdoc`.
	 * @param {Node} contract
	 */
	artifact(contract) {
		const { program } = this
		const line = program.linearize(contract)
		const library = contract.kind === 'library'
		const externals = this.externals(contract)
		for (const e of externals) {
			// Recursive or internal-only types have no external form. solc would reject them.
			for (const p of e.outputs) if (!e.storage) program.signatureType(p.type, library)
		}
		/** @param {string} kind */
		const special = (kind) => line.flatMap((base) => base.members).find((m) => m.t === 'Function' && m.kind === kind)
		const fallback = special('fallback')
		const receive = special('receive')
		const initializer = contract.members.find((/** @type {Node} */ m) => m.kind === 'constructor')

		const entryPoints = externals.map((e) => e.decl).filter((d) => d.t === 'Function')
		for (const extra of [fallback, receive]) if (extra) entryPoints.push(extra)
		const usage = usageOf(program, contract, entryPoints)
		if (usage.gap) {
			const reason = `cannot decide whether ${contract.name} raises ${usage.gap.name}`
			if (!program.problems) throw new Unsupported(reason, contract.file, contract.pos)
			program.problems.push(reason)
		}
		/** @param {string} tag @param {Set<Node>} used */
		const signals = (tag, used) => {
			const all = new Set(used)
			for (const base of line) for (const member of base.members) if (member.t === tag) all.add(member)
			return [...all].sort((a, b) => program.compareIds(a, b))
		}
		const errors = signals('Error', usage.errors)
		const events = signals('Event', usage.events)

		/** @type {Record<string, any>[]} */
		const abi = []
		if (initializer && !contract.abstract) {
			abi.push({
				inputs: this.list(this.parameters(initializer.params, initializer), false),
				stateMutability: initializer.mutability,
				type: 'constructor',
			})
		}
		for (const error of errors) {
			abi.push({ inputs: this.list(this.parameters(error.params, error), false), name: error.name, type: 'error' })
		}
		for (const event of events) {
			abi.push({
				anonymous: event.anonymous,
				inputs: this.parameters(event.params, event).map((p, i) => {
					const { name, type, internalType, components } = this.parameter(p.name, p.type, false)
					const { indexed } = event.params[i]
					return components ? { components, indexed, internalType, name, type } : { indexed, internalType, name, type }
				}),
				name: event.name,
				type: 'event',
			})
		}
		if (fallback) abi.push({ stateMutability: fallback.mutability, type: 'fallback' })
		/** @type {Map<string, External[]>} */
		const overloads = new Map()
		for (const e of externals) overloads.set(e.name, [...(overloads.get(e.name) ?? []), e])
		/** @type {External[]} */
		const functions = []
		for (const group of overloads.values()) {
			if (group.length > 1) group.sort((a, b) => selectorOf(a.signature) - selectorOf(b.signature))
			functions.push(...group)
		}
		for (const e of functions) {
			if (library && (e.storage || (e.mutability !== 'view' && e.mutability !== 'pure'))) continue
			abi.push({
				inputs: this.list(e.inputs, library),
				name: e.name,
				outputs: this.list(e.outputs, library),
				stateMutability: e.mutability,
				type: 'function',
			})
		}
		if (receive) abi.push({ stateMutability: receive.mutability, type: 'receive' })
		// Array.prototype.sort is stable, so equal names keep the id or selector order from above.
		abi.sort((a, b) => byteOrder(a.type, b.type) || byteOrder(a.name ?? '', b.name ?? ''))
		return { contractName: contract.name, abi, userdoc: this.userdoc(contract, initializer, externals, errors, events) }
	}

	// NatSpec

	/**
	 * Functions and getters a derived contract would override, by override key. A contract that does
	 * not define one passes on every candidate of its own bases.
	 * @param {Node} contract @returns {Map<string, Node[]>}
	 */
	overridable(contract) {
		const known = this.overridables.get(contract)
		if (known) return known
		/** @type {Map<string, Node[]>} */
		const table = new Map()
		for (const base of this.program.bases(contract)) {
			for (const [key, members] of this.overridable(base)) {
				const candidates = table.get(key) ?? []
				table.set(key, [...candidates, ...members.filter((m) => !candidates.includes(m))])
			}
		}
		for (const member of contract.members) {
			const callable =
				(member.t === 'Function' && member.kind !== 'constructor') ||
				(member.t === 'Variable' && member.visibility === 'public')
			if (callable) table.set(this.program.overrideKey(member), [member])
		}
		this.overridables.set(contract, table)
		return table
	}
	/** Functions a member overrides directly. @param {Node} member @returns {Node[]} */
	overridden(member) {
		if (!member.owner) return []
		const key = this.program.overrideKey(member)
		return [...new Set(this.program.bases(member.owner).flatMap((base) => this.overridable(base).get(key) ?? []))]
	}
	/** Tags of a function or state variable, including inherited ones. @param {Node} member @returns {Map<string, string[]>} */
	documentation(member) {
		const known = this.tags.get(member)
		if (known) return known
		let tags = parseTags(member.doc)
		if (member.kind !== 'constructor') {
			const reference = tags.get('inheritdoc')?.[0]?.trim()
			if (reference) {
				const source = this.program.lookupPath({ file: member.file }, reference.split('.'))[0]
				const target = source && this.findOverridden(member, source)
				if (!target) throw new Unsupported(`cannot resolve @inheritdoc ${reference}`, member.file, member.pos)
				tags = inheritTags(tags, this.documentation(target))
			} else if (tags.size === 0) {
				const bases = this.overridden(member)
				const [base] = bases
				if (base && bases.length === 1 && (member.t === 'Variable' || sameParameterNames(member, base))) {
					tags = inheritTags(tags, this.documentation(base))
				}
			}
		}
		this.tags.set(member, tags)
		return tags
	}
	/** @param {Node} member @param {Node} contract @returns {Node | undefined} */
	findOverridden(member, contract) {
		for (const candidate of this.overridden(member)) {
			if (candidate.owner === contract) return candidate
			const deeper = this.findOverridden(candidate, contract)
			if (deeper) return deeper
		}
		return undefined
	}
	/** @param {Node} contract @param {Node | undefined} initializer @param {External[]} externals @param {Node[]} errors @param {Node[]} events */
	userdoc(contract, initializer, externals, errors, events) {
		/** @type {Map<string, any>} */
		const methods = new Map()
		const constructorNotice = initializer && noticeOf(this.documentation(initializer))
		if (constructorNotice) methods.set('constructor', { notice: constructorNotice })
		for (const e of externals) {
			const notice = noticeOf(this.documentation(e.decl))
			if (notice) methods.set(e.signature, { notice })
		}
		/** @type {Map<string, any>} */
		const eventDocs = new Map()
		/** @type {Map<string, any>} */
		const errorDocs = new Map()
		for (const event of events) {
			const notice = noticeOf(parseTags(event.doc))
			if (notice) eventDocs.set(this.signalSignature(event), { notice })
		}
		for (const error of errors) {
			const notice = noticeOf(parseTags(error.doc))
			if (!notice) continue
			const signature = this.signalSignature(error)
			errorDocs.set(signature, [...(errorDocs.get(signature) ?? []), { notice }])
		}
		const notice = noticeOf(parseTags(contract.doc))
		return {
			...(errorDocs.size > 0 ? { errors: sorted(errorDocs) } : {}),
			...(eventDocs.size > 0 ? { events: sorted(eventDocs) } : {}),
			kind: 'user',
			methods: sorted(methods),
			...(notice ? { notice } : {}),
			version: 1,
		}
	}
	/** Unlike functions, errors and events of a library use plain ABI types. @param {Node} decl */
	signalSignature(decl) {
		return `${decl.name}(${this.program
			.paramTypes(decl)
			.map((type) => this.program.signatureType(type, false))
			.join(',')})`
	}
}

/** Storage mappings appear only in signatures of library functions. @param {Program} program @param {Type} type @returns {string} */
const mappingName = (program, type) =>
	`mapping(${program.signatureType(type.key, true)} => ${type.value.k === 'mapping' ? mappingName(program, type.value) : program.signatureType(type.value, true)})`

/** @param {Node} a @param {Node} b */
const sameParameterNames = (a, b) =>
	b.t === 'Function' &&
	a.params.length === b.params.length &&
	a.params.every((/** @type {Node} */ p, /** @type {number} */ i) => p.name === b.params[i].name)

/** @param {Map<string, any>} table */
const sorted = (table) => Object.fromEntries([...table].sort(([a], [b]) => byteOrder(a, b)))
