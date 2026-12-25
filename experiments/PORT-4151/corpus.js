/**
 * Compare the engine with `resolveArtifactsSync` on every Solidity file below a directory.
 * Run: node experiments/PORT-4151/corpus.js <unpacked npm package>
 */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileToday, newEngine } from './host.js'

const root = resolve(process.argv[2])
const engine = newEngine()
/** `rejected`: today's path throws, because of a missing dependency, another `solc` version, or no contract. */
const count = { files: 0, rejected: 0, contracts: 0, identical: 0, exact: 0, exactButWrong: 0 }
for (const name of readdirSync(root, { recursive: true })) {
	if (!name.endsWith('.sol') || name.includes('/test/') || name.includes('node_modules')) continue
	const path = `${root}/${name}`
	let today
	try {
		today = compileToday(path).artifacts
	} catch {
		count.rejected++
		continue
	}
	const { artifacts, exact, reasons } = engine.artifacts(path)
	const identical = JSON.stringify(artifacts) === JSON.stringify(today)
	count.files++
	count.contracts += Object.keys(today).length
	count.identical += Number(identical)
	count.exact += Number(exact)
	if (exact && !identical) count.exactButWrong++
	if (!identical || !exact) console.log(identical ? 'undecided' : 'different', name, reasons.join('; '))
}
console.log(JSON.stringify(count))
process.exitCode = count.exactButWrong > 0 ? 1 : 0
