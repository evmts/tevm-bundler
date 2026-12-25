/** Presents the pinned solc-js build as a `solc` executable, so forge compiles with the same compiler. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const solc = createRequire(import.meta.url)('solc')

if (process.argv.includes('--version')) {
	console.log(`solc, the solidity compiler commandline interface\nVersion: ${solc.version()}`)
} else if (process.argv.includes('--standard-json')) {
	process.stdout.write(solc.compile(readFileSync(0, 'utf8')))
} else {
	console.error(`unsupported arguments: ${process.argv.slice(2).join(' ')}`)
	process.exitCode = 1
}
