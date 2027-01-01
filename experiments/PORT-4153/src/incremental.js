/**
 * Thrown when a computation needs file contents that are not loaded yet.
 * The driver loads `path` and runs the computation again.
 */
export class Pending {
	/** @param {string} path */
	constructor(path) {
		this.path = path
	}
}

/**
 * A small demand-driven memo table. Every entry records what it read, including probes for
 * files that did not exist, so creating a file invalidates the answers that relied on its absence.
 */
export class Incremental {
	/** @type {Map<string, { value: unknown }>} */
	entries = new Map()
	/** @type {Map<string, Set<string>>} */
	dependents = new Map()
	/** @type {string[]} */
	stack = []
	/** Number of computations run. Tests and benchmarks read it. */
	computed = 0

	/**
	 * @template T
	 * @param {string} key
	 * @param {() => T} compute
	 * @returns {T}
	 */
	get(key, compute) {
		const reader = this.stack[this.stack.length - 1]
		if (reader !== undefined) {
			const readers = this.dependents.get(key)
			if (readers) readers.add(reader)
			else this.dependents.set(key, new Set([reader]))
		}
		const hit = this.entries.get(key)
		if (hit) return /** @type {T} */ (hit.value)
		this.stack.push(key)
		try {
			const value = compute()
			this.computed++
			this.entries.set(key, { value })
			return value
		} finally {
			this.stack.pop()
		}
	}

	/**
	 * Drops the entries for `keys` and everything computed from them.
	 * @param {Iterable<string>} keys
	 */
	invalidate(keys) {
		const queue = [...keys]
		while (queue.length > 0) {
			const key = /** @type {string} */ (queue.pop())
			this.entries.delete(key)
			const readers = this.dependents.get(key)
			if (!readers) continue
			this.dependents.delete(key)
			queue.push(...readers)
		}
	}
}
