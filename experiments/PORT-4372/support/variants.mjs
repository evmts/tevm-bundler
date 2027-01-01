import { loadBaseline, PACKAGE, resolved } from './fixtures.mjs'

/**
 * The declaration designs every type benchmark compares, as `(name, contract) => source`.
 *
 * - `today`: what `@tevm/runtime-rs` emits at the base commit.
 * - `json`: the same kernel type given a finished JSON ABI in place of strings, the obvious
 *   improvement that keeps `Contract<...>`.
 * - `resolved`: the candidate.
 * - `floor`: the same import and an `any` contract, which is what the checker costs regardless.
 */
export const loadVariants = () => {
	const baseline = loadBaseline()
	const candidate = (name, contract) => resolved({ [name]: contract }, 'dts', false, PACKAGE)
	return {
		today: (name, contract) => baseline({ [name]: contract }, 'dts', false),
		json: (name, contract) => {
			const source = candidate(name, contract)
			const result = source.replace(/^(export declare const \S+: \S+)\$Contract</m, '$1$Kernel<')
			if (result === source) throw new Error(`No contract export found for ${name}`)
			return result
		},
		resolved: candidate,
		floor: (name) =>
			`import type { Contract } from '${PACKAGE}';\nexport type Unused = Contract<string, readonly []>;\nexport declare const ${name}: any;\n`,
	}
}

export const quantile = (values, q) => {
	const sorted = [...values].sort((a, b) => a - b)
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
}
export const summary = (values) => ({
	n: values.length,
	median: Number(quantile(values, 0.5).toFixed(2)),
	p25: Number(quantile(values, 0.25).toFixed(2)),
	p75: Number(quantile(values, 0.75).toFixed(2)),
	p90: Number(quantile(values, 0.9).toFixed(2)),
})
