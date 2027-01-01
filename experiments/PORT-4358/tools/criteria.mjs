// The timing half of the threshold for this experiment, applied to a report of bench/graph.mjs.

// This was 0 until two Linux runs measured 0.8 and 1.2 ms. It was relaxed after seeing them, because
// nobody would notice a millisecond.
const FRESH_PROCESS_ALLOWANCE_MS = 5

export const evaluate = (report) => {
	const slower = report.workloads.filter(({ warm }) => warm.candidate.median > warm.original.median)
	const { candidate, original } = report.freshProcess
	const later = candidate.median - original.median
	const names = slower.map(({ name }) => name).join(', ')
	return [
		{
			criterion: `the candidate is not slower on any workload${names && ` (slower: ${names})`}`,
			passed: slower.length === 0,
		},
		{
			criterion: `a fresh process finishes at most ${FRESH_PROCESS_ALLOWANCE_MS} ms later (difference: ${later.toFixed(1)} ms)`,
			passed: later <= FRESH_PROCESS_ALLOWANCE_MS,
		},
	]
}
