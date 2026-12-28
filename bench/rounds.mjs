function count(name, value, minimum) {
	const n = Number(value)
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < minimum) {
		throw new RangeError(`${name} must be a decimal integer of at least ${minimum}`)
	}
	return n
}

export function readRounds(env) {
	const rounds = count('BENCH_ROUNDS', env.BENCH_ROUNDS ?? '30', 5)
	const warmup = count('BENCH_WARMUP', env.BENCH_WARMUP ?? '3', 1)
	if (!Number.isSafeInteger(rounds + warmup)) {
		throw new RangeError('BENCH_ROUNDS + BENCH_WARMUP must be a safe integer')
	}
	return { rounds, warmup }
}

export function readSeed(env) {
	const raw = env.BENCH_SEED ?? '0xbe7c4a11'
	const seed = Number(raw)
	if (!/^(?:[0-9]+|0x[0-9a-f]+)$/i.test(raw) || !Number.isSafeInteger(seed) || seed > 0xffffffff) {
		throw new RangeError('BENCH_SEED must be an unsigned 32-bit decimal or hexadecimal integer')
	}
	return seed
}
