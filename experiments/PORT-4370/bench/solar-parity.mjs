/**
 * Runs the same comparison for the strongest existing alternative: Solar's WebAssembly build, put
 * behind the repository pipeline in place of solc. Object key order is ignored, because an adapter
 * could fix it. Array order is reported separately, because generated modules depend on it.
 *
 *   SOLAR_SOLJSON=/path/to/solar-wasm/soljson.js node bench/solar-parity.mjs <directory> [options of parity.mjs]
 */
import { createRequire } from 'node:module'
import { relative } from 'node:path'
import { printDifference, readCorpus } from './corpus.mjs'
import { compile, loadSolc } from './reference.mjs'

const { root, files, remappings, verbose, read } = readCorpus(process.argv.slice(2))

/** @param {any} value @returns {any} */
const sortKeys = (value) =>
	Array.isArray(value)
		? value.map(sortKeys)
		: value && typeof value === 'object'
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((key) => [key, sortKeys(value[key])]),
				)
			: value
/** @param {any} artifacts */
const normalize = (artifacts) =>
	Object.values(artifacts)
		.map(({ contractName, abi, userdoc }) => sortKeys({ contractName, abi, userdoc }))
		.sort((a, b) => (a.contractName < b.contractName ? -1 : 1))
/** @param {any[]} list */
const unordered = (list) =>
	JSON.stringify(
		list.map((a) => [a.contractName, a.abi.map((/** @type {any} */ x) => JSON.stringify(x)).sort(), a.userdoc]),
	)

const engines = {
	solc: loadSolc(),
	solar: createRequire(import.meta.url)(/** @type {string} */ (process.env.SOLAR_SOLJSON)),
}
const time = { solc: 0, solar: 0 }
const tally = {
	files: files.length,
	same: 0,
	orderOnly: 0,
	different: 0,
	solarRejects: 0,
	solarOnlyAccepts: 0,
	rejectedByBoth: 0,
}
for (const file of files) {
	const [expected, actual] = /** @type {const} */ (['solc', 'solar']).map((name) => {
		const start = performance.now()
		try {
			return normalize(compile(engines[name], file, { remappings, read }).artifacts)
		} catch (error) {
			return /** @type {Error} */ (error)
		} finally {
			time[name] += performance.now() - start
		}
	})
	const name = relative(root, file)
	if (expected instanceof Error) tally[actual instanceof Error ? 'rejectedByBoth' : 'solarOnlyAccepts']++
	else if (actual instanceof Error) {
		tally.solarRejects++
		if (verbose) console.log(`solar rejects ${name}: ${String(actual.cause ?? actual.message).slice(0, 200)}`)
	} else if (JSON.stringify(expected) === JSON.stringify(actual)) tally.same++
	else if (unordered(/** @type {any[]} */ (expected)) === unordered(/** @type {any[]} */ (actual))) tally.orderOnly++
	else {
		tally.different++
		console.log(`DIFFERENT ${name}`)
		if (verbose) printDifference(/** @type {any[]} */ (expected), /** @type {any[]} */ (actual))
	}
}
console.log(
	JSON.stringify({
		root: relative(process.cwd(), root),
		...tally,
		acceptedBySolc: tally.same + tally.orderOnly + tally.different + tally.solarRejects,
		seconds: { solc: +(time.solc / 1000).toFixed(2), solar: +(time.solar / 1000).toFixed(2) },
	}),
)
