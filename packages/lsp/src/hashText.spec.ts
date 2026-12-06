import { describe, expect, it } from 'vitest'
import { hashText } from './hashText.js'

describe('hashText', () => {
	it('returns 0 for empty text', () => {
		expect(hashText('')).toBe(0)
	})

	it('matches the 31-polynomial over UTF-16 code units modulo 2^32', () => {
		const text = 'pragma solidity ^0.8.20; contract Ünï {}'
		let expected = 0n
		for (let i = 0; i < text.length; i++) {
			expected = (expected * 31n + BigInt(text.charCodeAt(i))) % 2n ** 32n
		}
		expect(hashText(text)).toBe(Number(expected))
	})

	it('stays an unsigned 32-bit integer at the largest intermediate value', () => {
		const hash = hashText('\uffff'.repeat(4096))
		expect(Number.isInteger(hash)).toBe(true)
		expect(hash).toBeGreaterThanOrEqual(0)
		expect(hash).toBeLessThan(2 ** 32)
	})

	it('changes when one character changes', () => {
		expect(hashText('contract A {}')).not.toBe(hashText('contract B {}'))
	})
})
