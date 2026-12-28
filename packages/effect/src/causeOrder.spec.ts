import { Effect, Logger } from 'effect'
import { expect, it } from 'vitest'
import { logAllErrors } from './index.js'

function collect(value: unknown) {
	const entries: unknown[] = []
	const logger = Logger.make(({ message, logLevel }) => {
		expect(logLevel.label).toBe('ERROR')
		entries.push(...(message as unknown[]))
	})
	const failure = Effect.runSync(
		Effect.fail(value).pipe(
			Effect.tapError(logAllErrors),
			Effect.flip,
			Effect.provide(Logger.replace(Logger.defaultLogger, logger)),
		),
	)
	expect(failure).toBe(value)
	return entries
}
const values: Array<[string, unknown]> = [
	['zero', 0],
	['an empty string', ''],
	['false', false],
	['null', null],
	['a bigint', 18n],
	['a symbol', Symbol('issue')],
	['a callable', () => 42],
	['a literal NaN', Number.NaN],
	['a frozen array', Object.freeze([1, 2])],
	['an untagged record', { message: 'unavailable' }],
]
it.each(values)('keeps %s as a terminal cause by identity', (_, cause) => {
	const outer = new Error('operation', { cause })
	const events = collect(outer)
	expect(events).toHaveLength(2)
	expect(events[0]).toBe(cause)
	expect(events[1]).toBe(outer)
})
it('reports distinct errors with identical text separately', () => {
	const inner = new Error('same')
	const outer = new Error('same', { cause: inner })
	const entries = collect(outer)
	expect(entries).toHaveLength(2)
	expect(entries[0]).toBe(inner)
	expect(entries[1]).toBe(outer)
})
it('preserves a null-prototype wrapper and its cause', () => {
	const wrapper = Object.assign(Object.create(null), { cause: 'missing' })
	expect(collect(wrapper)).toEqual(['missing', wrapper])
})
it('does not follow a sibling list on an AggregateError', () => {
	const group = new AggregateError([new Error('one'), new Error('two')], 'rejected', { cause: 'config' })
	expect(collect(group)).toEqual(['config', group])
})
it('reads an inherited cause only once', () => {
	let reads = 0
	const parent = {
		get cause() {
			reads++
			return 'prior'
		},
	}
	const item = Object.create(parent)
	expect(collect(item)).toEqual(['prior', item])
	expect(reads).toBe(1)
})
it('an uninspectable middle link retains the outer chain', () => {
	const inner = {
		get cause(): never {
			throw new Error('unavailable')
		},
	}
	const outer = { cause: inner }
	const entries = collect(outer)
	expect(entries).toHaveLength(2)
	expect(entries[0]).toBe(inner)
	expect(entries[1]).toBe(outer)
})
it('stops at undefined without manufacturing an additional entry', () => {
	const value = { cause: undefined }
	expect(collect(value)).toEqual([value])
})
it('logs a shared tail again for an independent failed operation', () => {
	const tail = Object.freeze({ cause: 7 })
	const first = new Error('read', { cause: tail }),
		second = new Error('write', { cause: tail })
	expect(collect(first)).toEqual([7, tail, first])
	expect(collect(second)).toEqual([7, tail, second])
})
it('iterates a long cause chain in reverse encounter order', () => {
	let root: unknown = 'source'
	const chain = [root]
	for (let i = 0; i < 256; i++) {
		root = { stage: i, cause: root }
		chain.push(root)
	}
	const entries = collect(root)
	expect(entries).toHaveLength(chain.length)
	entries.forEach((v, i) => {
		expect(v).toBe(chain[i])
	})
})
