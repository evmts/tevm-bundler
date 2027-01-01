/**
 * Compares the prototype with the repository pipeline (solc 0.8.39 and `@tevm/runtime`) on every
 * `.sol` file under a directory. A file passes only if all four modules are byte-identical.
 *
 *   node bench/parity.mjs <directory> [--remap prefix=target]... [--relax-pragma] [--verbose]
 */
import { relative } from 'node:path'
import { createSession, FORMATS } from '../src/index.mjs'
import { printDifference, readCorpus } from './corpus.mjs'
import { compile, emit, loadSolc } from './reference.mjs'

const { root, files, remappings, verbose, read } = readCorpus(process.argv.slice(2))
const solc = loadSolc()
const session = createSession({ remappings, readFile: read })
const tally = { files: files.length, exact: 0, mismatch: 0, unsupported: 0, rejectedByBoth: 0, rejectedBySolcOnly: 0 }
let contracts = 0
/** @type {Map<string, number>} */
const reasons = new Map()
const time = { solc: 0, prototype: 0 }

for (const file of files) {
	const name = relative(root, file)
	let start = performance.now()
	const ours = FORMATS.map((format) => session.generate(file, format))
	time.prototype += performance.now() - start
	const [{ status, reason = '' }] = /** @type {[any]} */ (ours)
	let artifacts
	start = performance.now()
	try {
		artifacts = compile(solc, file, { remappings, read }).artifacts
	} catch (error) {
		time.solc += performance.now() - start
		tally[status === 'exact' ? 'rejectedBySolcOnly' : 'rejectedByBoth']++
		if (verbose && status === 'exact') console.log(`solc only rejects ${name}: ${/** @type {Error} */ (error).message}`)
		continue
	}
	time.solc += performance.now() - start
	if (status !== 'exact') {
		tally.unsupported++
		const summary = reason.replace(/^.*?:\d+: /, '').replace(/near ".*/, '')
		reasons.set(summary, (reasons.get(summary) ?? 0) + 1)
		if (verbose) console.log(`unsupported ${name}: ${reason}`)
		continue
	}
	const different = FORMATS.filter((format, i) => emit(artifacts, format) !== ours[i]?.code)
	if (different.length === 0) {
		tally.exact++
		contracts += Object.keys(artifacts).length
		continue
	}
	tally.mismatch++
	console.log(`MISMATCH ${name} (${different.join(', ')})`)
	if (verbose) printDifference(Object.values(artifacts), ours[0]?.artifacts ?? [])
}
const accepted = tally.files - tally.rejectedByBoth - tally.rejectedBySolcOnly
console.log(
	JSON.stringify({
		root: relative(process.cwd(), root),
		...tally,
		acceptedBySolc: accepted,
		coverage: accepted ? `${((100 * tally.exact) / accepted).toFixed(1)}%` : 'n/a',
		contracts,
		seconds: { solc: +(time.solc / 1000).toFixed(2), prototype: +(time.prototype / 1000).toFixed(2) },
	}),
)
for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 15))
	console.log(`  ${count} × ${reason}`)
if (tally.mismatch > 0) process.exitCode = 1
