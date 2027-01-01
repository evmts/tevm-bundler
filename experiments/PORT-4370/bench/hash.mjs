/**
 * Prints one SHA-256 over all four modules of every `.sol` file in the given directories. Two
 * machines that print the same value generated identical bytes. No compiler is involved.
 *
 *   node bench/hash.mjs <directory>...
 */
import { createHash } from 'node:crypto'
import { globSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSession, FORMATS } from '../src/index.mjs'

for (const directory of process.argv.slice(2)) {
	const session = createSession()
	const hash = createHash('sha256')
	let exact = 0
	for (const name of globSync('**/*.sol', { cwd: directory })
		.map((path) => path.replaceAll('\\', '/'))
		.sort()) {
		const path = resolve(directory, name)
		if (!statSync(path).isFile()) continue
		for (const format of FORMATS) {
			const { status, code = '' } = session.generate(path, format)
			hash.update(`${name}\0${format}\0${status}\0${code}\0`)
			if (status === 'exact') exact++
		}
	}
	console.log(`${hash.digest('hex')}  ${exact} modules`)
}
