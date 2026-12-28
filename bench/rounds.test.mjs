import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRounds, readSeed } from './rounds.mjs'

test('uses the documented defaults, minima and explicit counts', () => {
	assert.deepEqual(readRounds({}), { rounds: 30, warmup: 3 })
	assert.deepEqual(readRounds({ BENCH_ROUNDS: '5', BENCH_WARMUP: '1' }), { rounds: 5, warmup: 1 })
	assert.deepEqual(readRounds({ BENCH_ROUNDS: '60', BENCH_WARMUP: '5' }), { rounds: 60, warmup: 5 })
})

test('rejects malformed and unrepresentable counts before timing', () => {
	for (const name of ['BENCH_ROUNDS', 'BENCH_WARMUP']) {
		for (const value of ['', ' ', 'oops', 'Infinity', '-5', '0', '5.5', '9007199254740992']) {
			assert.throws(() => readRounds({ [name]: value }), new RegExp(name))
		}
	}
	assert.throws(() => readRounds({ BENCH_ROUNDS: '4' }), /BENCH_ROUNDS/)
	assert.throws(() => readRounds({ BENCH_ROUNDS: String(Number.MAX_SAFE_INTEGER) }), /safe integer/)
})

test('shuffle seed is reported without numeric truncation', () => {
	assert.equal(readSeed({}), 0xbe7c4a11)
	assert.equal(readSeed({ BENCH_SEED: '0' }), 0)
	assert.equal(readSeed({ BENCH_SEED: '0xFFFFFFFF' }), 0xffffffff)
	for (const value of ['', ' ', 'wrong', '1.5', '-1', '4294967296', '0x100000001']) {
		assert.throws(() => readSeed({ BENCH_SEED: value }), /BENCH_SEED/)
	}
})
