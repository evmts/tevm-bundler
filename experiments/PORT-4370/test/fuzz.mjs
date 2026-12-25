/**
 * Differential fuzzing against solc: every accepted program must give a byte-identical interface.
 *
 *   node test/fuzz.mjs [programs] [first seed]
 *
 * With SOLAR_SOLJSON set, Solar's WebAssembly build is compared with solc on the same programs.
 */
import { createRequire } from 'node:module'
import { createSession } from '../src/index.mjs'
import { check } from '../src/verify.mjs'
import { generateProgram } from './generate.mjs'

const require = createRequire(import.meta.url)

/**
 * @param {any} compiler
 * @param {number} seed
 * @param {typeof createSession} [create] another build of the front end
 */
export const runSeed = (compiler, seed, create = createSession) => {
	const { entry, files } = generateProgram(seed)
	const result = create({ readFile: (path) => /** @type {string} */ (files[path]) }).analyze(entry)
	/** @type {Record<string, import('../src/index.mjs').Source>} */
	const sources = Object.fromEntries(Object.entries(files).map(([path, code]) => [path, { code, imports: [] }]))
	return { entry, files, sources, result, verdict: check(compiler, entry, sources, result.artifacts) }
}

if (import.meta.main ?? process.argv[1]?.endsWith('fuzz.mjs')) {
	const count = Number(process.argv[2] ?? 500)
	const first = Number(process.argv[3] ?? 1)
	const solc = require('solc')
	const solar = process.env.SOLAR_SOLJSON && require(process.env.SOLAR_SOLJSON)
	const tally = { programs: count, exact: 0, unsupported: 0, invalid: 0, mismatch: 0 }
	/** @type {Record<string, number>} */
	const other = {}
	/** @type {Map<string, number>} */
	const notes = new Map()
	const note = (/** @type {string} */ text) => notes.set(text, (notes.get(text) ?? 0) + 1)
	for (let seed = first; seed < first + count; seed++) {
		const { entry, sources, result, verdict } = runSeed(solc, seed)
		if (verdict.status === 'rejected') {
			tally.invalid++
			note(`solc: ${verdict.errors[0]?.split('\n')[0]}`)
			continue
		}
		if (solar) {
			const { status } = check(solar, entry, sources, verdict.artifacts ?? result.artifacts)
			other[status] = (other[status] ?? 0) + 1
			if (status === 'mismatch' || status === 'rejected') note(`solar ${status}, for example seed ${seed}`.slice(0, 14))
		}
		if (result.status !== 'exact') {
			tally.unsupported++
			note(`prototype: ${result.reason?.replace(/^.*?:\d+: /, '').replace(/\d+/g, 'N')}`)
		} else if (verdict.status === 'confirmed') tally.exact++
		else {
			tally.mismatch++
			console.log(`MISMATCH seed ${seed}`)
		}
	}
	console.log(JSON.stringify(solar ? { ...tally, solar: other } : tally))
	for (const [text, times] of [...notes].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${times} × ${text}`)
	if (tally.mismatch > 0) process.exitCode = 1
}
