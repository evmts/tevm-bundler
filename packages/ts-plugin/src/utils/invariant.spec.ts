import { describe, expect, expectTypeOf, it } from 'vitest'
import { invariant } from './invariant.js'

describe(invariant.name, () => {
	it('should throw an error if condition is false', () => {
		const condition = false
		const message = 'message'
		expect(() => invariant(condition, message)).toThrowError(message)
	})
	it('should not throw an error if condition is true and cast type to truthy value', () => {
		const condition = {} as {} | undefined
		const message = 'message'
		invariant(condition, message)
		expectTypeOf(condition).toBeObject()
	})

	it('should handle falsy values correctly', () => {
		const falsyValues = [false, 0, Number.NaN, '', null, undefined]

		falsyValues.forEach((value) => {
			expect(() => invariant(value, 'falsy value')).toThrowError('falsy value')
		})
	})

	it('should narrow union types when condition is truthy', () => {
		const requireString = (value: string | null | undefined) => {
			invariant(value, 'String is null')
			expectTypeOf(value).toBeString()
			return value
		}
		const requireNumber = (value: number | undefined) => {
			invariant(value, 'Number is undefined')
			expectTypeOf(value).toBeNumber()
			return value
		}

		expect(requireString('hello')).toBe('hello')
		expect(requireNumber(42)).toBe(42)
	})
})
