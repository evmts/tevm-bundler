'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')

const report = (warm, freshProcess) => ({
	workloads: [
		{ name: 'small', warm: { candidate: { median: 1 }, original: { median: 2 } } },
		{ name: 'large', warm: { candidate: { median: warm }, original: { median: 20 } } },
	],
	freshProcess: { candidate: { median: freshProcess }, original: { median: 30 } },
})

test('the Mac check fails on each timing criterion separately', async () => {
	const { evaluate } = await import('../tools/criteria.mjs')
	const verdict = (...args) => evaluate(report(...args)).map(({ passed }) => passed)
	assert.deepEqual(verdict(10, 31), [true, true])
	assert.deepEqual(verdict(21, 31), [false, true])
	assert.deepEqual(verdict(10, 36), [true, false])
	assert.match(evaluate(report(21, 31))[0].criterion, /slower: large\)/)
})
