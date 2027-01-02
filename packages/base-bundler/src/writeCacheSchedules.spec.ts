import { setImmediate } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { compiled, logger, probe, snapshot } from './testing-utils.probe.js'
import { writeCache } from './writeCache.js'

const path = '/project/Entry.sol'
const events = ['abi', 'dts', 'bytecode', 'mjs'] as const
type Event = (typeof events)[number]

const permutations = (remaining: readonly Event[]): Event[][] => {
	if (remaining.length === 0) return [[]]
	return remaining.flatMap((next) =>
		permutations(remaining.filter((event) => event !== next)).map((tail) => [next, ...tail]),
	)
}

const observe = (writing: Promise<void>) => {
	let state: unknown = 'pending'
	writing.then(
		() => {
			state = 'fulfilled'
		},
		(error) => {
			state = error
		},
	)
	return () => state
}

// Project a prefix onto one caller's two operations. The first failure wins
// immediately. Success needs both completions. See verify/writeCacheSchedules.smt2.
const expected = (prefix: Event[], failures: Map<Event, Error>, a: Event, b: Event) => {
	const own = prefix.filter((event) => event === a || event === b)
	const failed = own.find((event) => failures.has(event))
	if (failed) return failures.get(failed)
	return own.length === 2 ? 'fulfilled' : 'pending'
}

// Two cold requests for the same module, with different compiler selections.
// Each of the 24 completion orders runs with all 16 success/failure assignments.
const schedules = permutations(events).map((order) => ({ order }))
it.each(schedules)('isolates concurrent cache writes as $order settle', async ({ order }) => {
	const cache = probe()
	const log = logger()
	const abi = snapshot({})
	const bytecode = compiled()
	for (let mask = 0; mask < 16; mask++) {
		const writes = {
			abi: Promise.withResolvers<string>(),
			dts: Promise.withResolvers<string>(),
			bytecode: Promise.withResolvers<string>(),
			mjs: Promise.withResolvers<string>(),
		}
		const failures = new Map<Event, Error>()
		for (const [index, event] of events.entries()) {
			if (mask & (1 << index)) failures.set(event, new Error(event))
		}

		cache.writeArtifacts
			.mockClear()
			.mockReturnValueOnce(writes.abi.promise)
			.mockReturnValueOnce(writes.bytecode.promise)
		cache.writeDts.mockClear().mockReturnValue(writes.dts.promise)
		cache.writeMjs.mockClear().mockReturnValue(writes.mjs.promise)
		const dts = observe(writeCache(log, cache, abi, 'types', path, 'dts', true, 'abi'))
		const mjs = observe(writeCache(log, cache, bytecode, 'runtime', path, 'mjs', true, 'bytecode'))

		expect(cache.writeArtifacts.mock.calls).toEqual([
			[path, abi, 'abi'],
			[path, bytecode, 'bytecode'],
		])
		expect(cache.writeDts.mock.calls).toEqual([[path, 'types']])
		expect(cache.writeMjs.mock.calls).toEqual([[path, 'runtime']])

		const prefix: Event[] = []
		const check = async () => {
			// Drain promise reactions without assuming a fixed number of microtasks.
			await setImmediate()
			const context = `failed=[${[...failures.keys()]}], completed=[${prefix}]`
			expect(dts(), context).toBe(expected(prefix, failures, 'abi', 'dts'))
			expect(mjs(), context).toBe(expected(prefix, failures, 'bytecode', 'mjs'))
		}
		await check()
		for (const event of order) {
			prefix.push(event)
			if (failures.has(event)) writes[event].reject(failures.get(event))
			else writes[event].resolve(event)
			await check()
		}
	}
})

it('reports the first rejection when both writes fail before the next microtask', async () => {
	const cache = probe()
	const artifact = Promise.withResolvers<string>()
	const sidecar = Promise.withResolvers<string>()
	cache.writeArtifacts.mockReturnValue(artifact.promise)
	cache.writeMjs.mockReturnValue(sidecar.promise)

	const writing = writeCache(logger(), cache, compiled(), 'runtime', path, 'mjs', true, 'bytecode')
	const first = new Error('sidecar unavailable')
	sidecar.reject(first)
	artifact.reject(new Error('artifacts unavailable'))
	await expect(writing).rejects.toBe(first)
})

it('keeps a diagnostic-only declaration independent of a concurrent artifact-only CJS write', async () => {
	const cache = probe()
	const diagnostic = Promise.withResolvers<string>()
	const artifact = Promise.withResolvers<string>()
	cache.writeDts.mockReturnValue(diagnostic.promise)
	cache.writeArtifacts.mockReturnValue(artifact.promise)

	const value = compiled()
	const cjs = observe(writeCache(logger(), cache, value, 'runtime', path, 'cjs', true, 'bytecode'))
	const dts = observe(writeCache(logger(), cache, snapshot(), '// no contracts', path, 'dts', false, 'abi'))
	expect(cache.writeArtifacts.mock.calls).toEqual([[path, value, 'bytecode']])
	expect(cache.writeDts.mock.calls).toEqual([[path, '// no contracts']])
	expect(cache.writeMjs).not.toHaveBeenCalled()

	const failure = new Error('declaration unavailable')
	diagnostic.reject(failure)
	await setImmediate()
	expect(dts()).toBe(failure)
	expect(cjs()).toBe('pending')

	artifact.resolve('artifacts')
	await setImmediate()
	expect(cjs()).toBe('fulfilled')
})
