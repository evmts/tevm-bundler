#!/usr/bin/env node
// The project's own `solc` npm package behind the two options tevmc uses. For systems where the
// native solc cannot start: official Linux builds 0.7.6 to 0.8.28 need glibc, so Alpine lacks them.
// solc's own `solcjs` cannot do this job. It prints a banner before its JSON and fails with EAGAIN
// when its input arrives in pieces.
import { createRequire } from 'node:module'

const solc = createRequire(`${process.cwd()}/`)('solc')
if (process.argv.includes('--version')) {
	console.log(`Version: ${solc.version()}`)
} else {
	const chunks = []
	for await (const chunk of process.stdin) chunks.push(chunk)
	process.stdout.write(solc.compile(Buffer.concat(chunks).toString('utf8')))
}
