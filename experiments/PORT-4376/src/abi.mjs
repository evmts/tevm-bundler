/**
 * ABI and userdoc of every contract in the entry file, in solc's JSON shape and order.
 */
import { createRequire } from 'node:module'
import { Abstain } from './abstain.mjs'
import { Natspec } from './natspec.mjs'
import { Reach } from './reach.mjs'
import { Resolver } from './resolve.mjs'

/** @typedef {import('./parse.mjs').Decl} Decl */
/** @typedef {import('./parse.mjs').Param} Param */
/** @typedef {import('./resolve.mjs').Shape} Shape */
/** @typedef {{ name: string, shape: Shape, indexed?: boolean }} Slot */

/** @type {((text: string) => string) | undefined} */
let keccak
/** Only needed to order overloaded functions, so the hash library loads on first use. @param {string} text @returns {string} */
const selector = (text) => {
	if (keccak === undefined)
		keccak = /** @type {(text: string) => string} */ (createRequire(import.meta.url)('js-sha3').keccak256)
	return keccak(text).slice(0, 8)
}

/** @param {Slot} slot @param {boolean} library @returns {any} */
const field = ({ name, shape, indexed }, library) => ({
	...(shape.components === undefined ? {} : { components: shape.components.map((c) => field(c, library)) }),
	...(indexed === undefined ? {} : { indexed }),
	internalType: shape.internal,
	name,
	type: library && shape.components === undefined ? shape.lib : shape.abi,
})

/**
 * @param {{ files: Map<string, any>, entry: any }} graph
 * @returns {Record<string, { abi: any[], userdoc: any }>} keyed by contract name, sorted as solc sorts them
 */
export const describe = (graph) => {
	const r = new Resolver(graph)
	const reach = new Reach(r)
	const at = (/** @type {Decl} */ d) => ({ file: d.file, contract: d.contract })

	const slots = (/** @type {Param[]} */ params, /** @type {Decl} */ d, event = false) =>
		params.map((p) => {
			const shape = r.shape(p.type, at(d))
			return event ? { name: p.name, shape, indexed: p.indexed } : { name: p.name, shape }
		})

	/** Inputs and outputs of the accessor that solc generates for a public state variable. @param {Decl} v */
	const accessor = (v) => {
		/** @type {Slot[]} */
		const inputs = []
		let type = v.x.type
		let label = ''
		for (;;) {
			if (type.t === 'map') {
				inputs.push({ name: type.keyName, shape: r.shape(type.key, at(v)) })
				label = type.valName
				type = type.val
			} else if (type.t === 'arr') {
				// The length is evaluated even though it does not show, so that a bad one is not accepted silently.
				if (type.size !== null) r.constant(type.size, at(v))
				inputs.push({ name: '', shape: { abi: 'uint256', internal: 'uint256', sig: 'uint256', lib: 'uint256' } })
				// The name of a mapping's value also names what an array inside it finally yields.
				type = type.base
			} else break
		}
		const shape = r.shape(type, at(v))
		if (shape.components === undefined) return { inputs, outputs: [{ name: label, shape }] }
		const outputs = shape.components.filter((c) => !c.shape.abi.startsWith('mapping(') && !c.shape.abi.endsWith(']'))
		if (outputs.length === 0) throw new Abstain('type', `accessor of ${v.name} returns nothing`)
		return { inputs, outputs }
	}

	/** @type {Map<Decl, { inputs: Slot[], outputs: Slot[], signature: string }>} */
	const external = new Map()
	const describeCall = (/** @type {Decl} */ d) => {
		const memo = external.get(d)
		if (memo !== undefined) return memo
		const { inputs, outputs } =
			d.k === 'var' ? accessor(d) : { inputs: slots(d.x.params, d), outputs: slots(d.x.returns, d) }
		const library = d.contract?.x.kind === 'library'
		const text = inputs.map(({ shape }, i) =>
			library ? shape.lib + (d.k === 'function' && d.x.params[i].loc === 'storage' ? ' storage' : '') : shape.sig,
		)
		const call = { inputs, outputs, signature: `${d.name}(${text.join(',')})` }
		external.set(d, call)
		return call
	}
	const natspec = new Natspec(r, (d) => describeCall(d).signature)
	const signature = (/** @type {Decl} */ d) =>
		`${d.name}(${slots(d.x.params, d)
			.map((s) => s.shape.sig)
			.join(',')})`

	/** @param {Decl} contract */
	const build = (contract) => {
		const line = r.line(contract)
		const library = contract.x.kind === 'library'
		/** @type {{ type: string, name: string, item: any }[]} */
		const items = []
		/** @type {Record<string, any>} */
		const methods = {}

		const creation = contract.x.functions.find((/** @type {Decl} */ f) => f.x.fkind === 'constructor')
		if (creation !== undefined) {
			const inputs = slots(creation.x.params, creation)
			// Constructor modifiers include base constructor calls, whose arguments cannot change the ABI.
			if (!contract.x.abstract)
				items.push({
					type: 'constructor',
					name: '',
					item: { inputs: inputs.map((s) => field(s, false)), stateMutability: creation.x.mut, type: 'constructor' },
				})
			const notice = natspec.notice(creation)
			if (notice !== '') methods['constructor'] = { notice }
		}
		for (const kind of ['fallback', 'receive']) {
			const f = line.flatMap((c) => c.x.functions).find((g) => g.x.fkind === kind)
			if (f !== undefined) items.push({ type: kind, name: '', item: { stateMutability: f.x.mut, type: kind } })
		}

		/** @type {Map<string, Decl>} */
		const functions = new Map()
		for (const base of line) {
			const own = [
				...base.x.functions.filter(
					(/** @type {Decl} */ f) => f.x.fkind === 'function' && (f.x.vis === 'public' || f.x.vis === 'external'),
				),
				...base.x.vars.filter((/** @type {Decl} */ v) => v.x.vis === 'public'),
			]
			for (const d of own) {
				const key = describeCall(d).signature
				if (!functions.has(key)) functions.set(key, d)
			}
		}
		/** @type {Map<string, [string, Decl][]>} */
		const byName = new Map()
		for (const entry of functions) {
			const list = byName.get(entry[1].name)
			if (list === undefined) byName.set(entry[1].name, [entry])
			else list.push(entry)
		}
		for (const list of byName.values()) {
			if (list.length > 1) {
				const order = new Map(list.map(([key]) => [key, selector(key)]))
				list.sort((a, b) =>
					/** @type {string} */ (order.get(a[0])) < /** @type {string} */ (order.get(b[0])) ? -1 : 1,
				)
			}
			for (const [key, d] of list) {
				const { inputs, outputs } = describeCall(d)
				const notice = natspec.notice(d)
				if (notice !== '') methods[key] = { notice }
				const storage =
					[...inputs, ...outputs].some((s) => s.shape.mapping) ||
					(d.k === 'function' && [...d.x.params, ...d.x.returns].some((/** @type {Param} */ p) => p.loc === 'storage'))
				const mut = d.k === 'var' ? 'view' : d.x.mut
				if (library) {
					// A library is called with delegatecall, so only functions that cannot write and need no storage reference are listed.
					if (storage || (mut !== 'view' && mut !== 'pure')) continue
				} else if (storage) throw new Abstain('type', `${d.name} exposes a storage type`)
				items.push({
					type: 'function',
					name: d.name,
					item: {
						inputs: inputs.map((s) => field(s, library)),
						name: d.name,
						outputs: outputs.map((s) => field(s, library)),
						stateMutability: mut,
						type: 'function',
					},
				})
			}
		}

		const byPosition = (/** @type {Decl} */ a, /** @type {Decl} */ b) => a.file.order - b.file.order || a.pos - b.pos
		const signals = [...line.flatMap((c) => c.x.signals), ...reach.foreign(contract).sort(byPosition)]
		/** @type {Record<string, any>} */
		const errors = {}
		/** @type {Record<string, any>} */
		const events = {}
		// Of several events with one signature, the most derived declaration supplies the text, even when it has none.
		const documented = new Set()
		for (const d of signals) {
			if (d.k !== 'event' || documented.has(signature(d))) continue
			documented.add(signature(d))
			const notice = natspec.notice(d)
			if (notice !== '') events[signature(d)] = { notice }
		}
		for (const d of signals.sort(byPosition)) {
			if (d.k === 'event') {
				items.push({
					type: 'event',
					name: d.name,
					item: {
						anonymous: d.x.anonymous,
						inputs: slots(d.x.params, d, true).map((s) => field(s, false)),
						name: d.name,
						type: 'event',
					},
				})
			} else {
				const notice = natspec.notice(d)
				items.push({
					type: 'error',
					name: d.name,
					item: { inputs: slots(d.x.params, d).map((s) => field(s, false)), name: d.name, type: 'error' },
				})
				if (notice !== '') (errors[signature(d)] ??= []).push({ notice })
			}
		}
		// Array.prototype.sort is stable, which keeps overloads in selector or declaration order.
		items.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

		const notice = natspec.notice(contract)
		return {
			abi: items.map((i) => i.item),
			userdoc: {
				...(Object.keys(errors).length > 0 ? { errors: sorted(errors) } : {}),
				...(Object.keys(events).length > 0 ? { events: sorted(events) } : {}),
				kind: 'user',
				methods: sorted(methods),
				...(notice !== '' ? { notice } : {}),
				version: 1,
			},
		}
	}

	const contracts = [...graph.entry.contracts].sort((a, b) => (a.name < b.name ? -1 : 1))
	if (contracts.length === 0) throw new Abstain('empty', 'no contract in the entry file')
	if (new Set(contracts.map((c) => c.name)).size !== contracts.length) throw new Abstain('name', 'duplicate contract')
	return Object.fromEntries(contracts.map((c) => [c.name, build(c)]))
}

/** @param {Record<string, any>} o */
const sorted = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1)))
