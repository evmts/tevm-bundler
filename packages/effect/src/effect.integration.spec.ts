import { join } from 'node:path'
import { Effect, Logger } from 'effect'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { logAllErrors, RequireError, resolveAsync, resolveSync } from './index.js'

function checkFailure(failure: unknown, expected: unknown[]) {
	const logged: unknown[] = []
	const logger = Logger.make(({ message }) => logged.push(...(message as unknown[])))
	const result = Effect.runSync(
		Effect.fail(failure).pipe(
			Effect.tapError(logAllErrors),
			Effect.flip,
			Effect.provide(Logger.replace(Logger.defaultLogger, logger)),
		),
	)
	expect(result).toBe(failure)
	expect(logged).toHaveLength(expected.length)
	for (const [i, entry] of expected.entries()) expect(logged[i]).toBe(entry)
}

describe('logAllErrors with Effect', () => {
	it.each([undefined, null])('preserves a %s failure', (value) => {
		checkFailure(value, [value])
	})

	it.each([true, false])('visits cyclic causes once, self-cycle: %s', (self) => {
		const error = new Error('outer')
		const inner = new Error('inner', { cause: error })
		let reads = 0
		// Bound the regression so a broken traversal fails instead of hanging.
		Object.defineProperty(error, 'cause', {
			get() {
				if (++reads > 3) throw new Error('Repeated cause traversal')
				return self ? error : inner
			},
		})
		checkFailure(error, self ? [error] : [inner, error])
	})

	it('keeps the failure when reading its cause throws', () => {
		const error = {
			get cause() {
				throw new Error('unavailable')
			},
		}
		checkFailure(error, [error])
	})
})

it('narrows RequireError by its tag and removes the error after recovery', () => {
	const error = new RequireError('missing')
	expectTypeOf(error._tag).toEqualTypeOf<'RequireError'>()
	const recovered = Effect.fail(error).pipe(Effect.catchTag('RequireError', (cause) => Effect.succeed(cause.message)))
	expectTypeOf<Effect.Effect.Error<typeof recovered>>().toBeNever()
	expect(Effect.runSync(recovered)).toBe(error.message)
})

it('resolves synchronously relative to the current directory when basedir is absent', () => {
	expect(Effect.runSync(resolveSync('./package.json', {}))).toBe(join(process.cwd(), 'package.json'))
})

it('resolves asynchronously relative to the current directory when basedir is absent', async () => {
	expect(await Effect.runPromise(resolveAsync('./package.json', {}))).toBe(join(process.cwd(), 'package.json'))
})
