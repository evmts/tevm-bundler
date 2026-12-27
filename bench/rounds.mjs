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
