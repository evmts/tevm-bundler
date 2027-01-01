/**
 * Runs inside the app. When webpack replaces a Solidity module, moves the
 * accounts that run the old code to the new code and leaves their storage alone.
 *
 * A swap is all or nothing: every account of every updated module is checked
 * before the first write, and a refused swap leaves chain and app as they were.
 */

/**
 * @typedef {{ code: string, holes: Record<string, { type: string, at: { start: number, length: number }[] }>, layout: { label: string, slot: string, offset: number, type: string, shape: string }[], init: string }} HotArtifact
 * @typedef {{ status: 'swapped' | 'refused' | 'failed', accounts: { address: string, contract: string }[], untracked: string[], reasons: string[], notices: string[], ms: number }} SwapEvent
 *
 * @typedef {object} LiveChain
 * @property {() => Promise<Iterable<string>> | Iterable<string>} accounts addresses that may hold code
 * @property {(address: string) => Promise<string>} getCode
 * @property {(address: string, code: string) => Promise<void>} setCode
 */

/** @type {{ chain: LiveChain, onSwap: (event: SwapEvent) => void, onRefuse: (event: SwapEvent) => void } | undefined} */
let connection
/** @type {Map<string, { live: Record<string, HotArtifact>, handles: Map<string, Set<{ ref: WeakRef<any>, derive: (base: any) => any }>> }>} */
const modules = new Map()
/** @type {Map<string, { contracts: Record<string, any>, artifacts: Record<string, HotArtifact> }>} */
let updates = new Map()
/** @type {Promise<void>} */
let work = Promise.resolve()

const hex = (/** @type {string} */ code) => code.toLowerCase()
const slice = (/** @type {string} */ code, /** @type {{ start: number, length: number }} */ { start, length }) =>
	code.slice(2 + start * 2, 2 + (start + length) * 2)
const splice = (
	/** @type {string} */ code,
	/** @type {{ start: number, length: number }} */ { start, length },
	/** @type {string} */ value,
) => code.slice(0, 2 + start * 2) + value + code.slice(2 + (start + length) * 2)

const mask = (/** @type {string} */ code, /** @type {HotArtifact} */ { holes }) => {
	for (const { at } of Object.values(holes))
		for (const hole of at) code = splice(code, hole, '0'.repeat(hole.length * 2))
	return code
}

/** Why storage written by `before` would be misread by `after`. Appending variables is fine. */
export const explainLayoutChange = (
	/** @type {HotArtifact['layout']} */ before,
	/** @type {HotArtifact['layout']} */ after,
) => {
	const reasons = []
	const place = (/** @type {HotArtifact['layout'][number]} */ { slot, offset, label }) =>
		slot === 'namespace' ? label : `slot ${slot}${offset ? ` offset ${offset}` : ''}`
	for (const old of before) {
		const next = after.find((variable) => variable.label === old.label && place(variable) === place(old))
		if (!next) {
			const moved = after.find((variable) => variable.label === old.label)
			reasons.push(
				moved
					? `${old.label} moved from ${place(old)} to ${place(moved)}`
					: `${old.label} (${old.type}, ${place(old)}) was removed or renamed`,
			)
		} else if (next.shape !== old.shape) {
			reasons.push(
				`${old.label} at ${place(old)} changed from ${old.type} to ${next.type}${old.type === next.type ? ' with different members' : ''}`,
			)
		}
	}
	return reasons
}

/** Copies per-deployment values out of the running code into its successor. */
const carryHoles = (
	/** @type {string} */ running,
	/** @type {HotArtifact} */ before,
	/** @type {HotArtifact} */ after,
	/** @type {string[]} */ reasons,
) => {
	let code = after.code
	for (const [name, hole] of Object.entries(after.holes)) {
		const old = before.holes[name]
		if (!old || old.type !== hole.type) {
			reasons.push(
				old
					? `immutable ${name} changed from ${old.type} to ${hole.type}`
					: `${name} has no value yet: only a constructor or linker can set it`,
			)
			continue
		}
		const value = slice(running, /** @type {any} */ (old.at[0]))
		for (const at of hole.at) code = splice(code, at, value)
	}
	return code
}

/** Tracks a contract object, and those derived from it, so that they can follow an ABI change. */
const track = (
	/** @type {any} */ contract,
	/** @type {Set<any>} */ handles,
	/** @type {(base: any) => any} */ derive,
) => {
	handles.add({ ref: new WeakRef(contract), derive })
	for (const method of ['withAddress', 'withCode']) {
		const original = contract[method]
		contract[method] = (/** @type {any} */ value) =>
			track(original(value), handles, (base) => derive(base)[method](value))
	}
	return contract
}

const follow = (/** @type {any} */ target, /** @type {any} */ source) => {
	for (const key of Object.keys(target)) if (!(key in source)) delete target[key]
	Object.assign(target, source)
}

const apply = async (/** @type {typeof updates} */ batch) => {
	const startedAt = performance.now()
	/** @type {SwapEvent} */
	const event = { status: 'swapped', accounts: [], untracked: [], reasons: [], notices: [], ms: 0 }
	/** @type {{ address: string, from: string, to: string }[]} */
	const writes = []
	/** @type {{ address: string, from: string, to: string }[]} */
	const written = []
	try {
		for (const address of (await connection?.chain.accounts()) ?? []) {
			const running = hex(await /** @type {any} */ (connection).chain.getCode(address))
			if (running === '0x') continue
			let known = false
			for (const [id, { live }] of modules) {
				const name = Object.keys(live).find((name) => {
					const artifact = /** @type {HotArtifact} */ (live[name])
					return artifact.code.length === running.length && mask(running, artifact) === artifact.code
				})
				if (!name) continue
				known = true
				const update = batch.get(id)
				if (!update) break
				const before = /** @type {HotArtifact} */ (live[name])
				const after = update.artifacts[name]
				const contract = `${id}:${name}`
				if (!after || after.code === '0x') {
					event.reasons.push(`${contract} no longer exists but ${address} still runs it`)
					break
				}
				const reasons = explainLayoutChange(before.layout, after.layout)
				const to = carryHoles(running, before, after, reasons)
				event.reasons.push(...reasons.map((reason) => `${contract}: ${reason}`))
				if (before.init !== after.init) {
					event.notices.push(`${contract}: constructor or initial values changed; ${address} keeps its existing state`)
				}
				event.accounts.push({ address, contract })
				writes.push({ address, from: running, to })
				break
			}
			if (!known) event.untracked.push(address)
		}
		if (event.reasons.length > 0) {
			event.status = 'refused'
		} else {
			for (const write of writes) {
				written.push(write)
				await /** @type {any} */ (connection).chain.setCode(write.address, write.to)
			}
			for (const [id, { contracts, artifacts }] of batch) {
				const module = /** @type {any} */ (modules.get(id))
				module.live = artifacts
				for (const [name, contract] of Object.entries(contracts)) {
					const handles = module.handles.get(name) ?? new Set()
					module.handles.set(name, handles)
					for (const handle of handles) {
						const target = handle.ref.deref()
						if (!target) handles.delete(handle)
						else follow(target, handle.derive(contract))
					}
					// Re-wrap after following, because following copied the plain methods over.
					const targets = [...handles]
					handles.clear()
					for (const { ref, derive } of targets) if (ref.deref()) track(ref.deref(), handles, derive)
					track(contract, handles, (base) => base)
				}
			}
		}
	} catch (error) {
		event.status = 'failed'
		event.reasons.push(String(error))
		for (const { address, from } of written.reverse()) await connection?.chain.setCode(address, from)
	}
	event.ms = performance.now() - startedAt
	if (event.status === 'swapped') connection?.onSwap(event)
	else connection?.onRefuse(event)
}

/**
 * Called by generated modules.
 * @param {string} id
 * @param {Record<string, any>} contracts
 * @param {Record<string, HotArtifact>} artifacts
 */
export const register = (id, contracts, artifacts) => {
	if (!modules.has(id)) {
		const handles = new Map()
		for (const [name, contract] of Object.entries(contracts)) {
			handles.set(name, new Set())
			track(contract, handles.get(name), (base) => base)
		}
		modules.set(id, { live: artifacts, handles })
		return
	}
	// webpack re-runs all modules of one update synchronously, so a microtask sees them together.
	if (updates.size === 0) {
		work = work
			.then(() => {
				const batch = updates
				updates = new Map()
				return apply(batch)
			})
			// A throwing callback must not stop later swaps.
			.catch((error) => console.error(error))
	}
	updates.set(id, { contracts, artifacts })
}

/**
 * Connects the app's in-memory chain. Without a connection only contract objects are kept up to date.
 *
 * @param {LiveChain} chain
 * @param {{ onSwap?: (event: SwapEvent) => void, onRefuse?: (event: SwapEvent) => void }} [options]
 *   `onRefuse` defaults to a page reload, which is what every edit does without this module.
 */
export const connectLiveChain = (chain, { onSwap = () => {}, onRefuse } = {}) => {
	connection = {
		chain,
		onSwap,
		onRefuse:
			onRefuse ??
			((event) => {
				console
					.warn(`[tevm] state cannot be kept, reloading:\n${event.reasons.join('\n')}`)(/** @type {any} */ globalThis)
					.location?.reload()
			}),
	}
}

/** Resolves when every swap that has started is finished. */
export const settled = () => work
