import { all, logError } from 'effect/Effect'

/**
 * Logs each cause once, starting with the deepest cause.
 * @param {unknown} e
 * @returns {import("effect/Effect").Effect<void, never, never>}
 * @internal
 * @example
 * ```typescript
 * import { logAllErrors } from '@tevm/effect'
 * import { Effect } from 'effect'
 *
 * const program = Effect.fail(new Error('Unable to load configuration')).pipe(
 *   Effect.tapError(logAllErrors)
 * )
 * const result = await Effect.runPromiseExit(program)
 * console.log(result._tag) // 'Failure'
 * ```
 */
export const logAllErrors = (e) => {
	const errors = new Set([e])
	let current = e
	while (current !== null && typeof current === 'object') {
		try {
			current = /** @type {{ cause?: unknown }} */ (current).cause
		} catch {
			// A throwing getter must not replace the original failure.
			break
		}
		if (current === undefined || errors.has(current)) break
		errors.add(current)
	}
	return all(
		Array.from(errors)
			.reverse()
			.map((error) => logError(error)),
		{ discard: true },
	)
}
