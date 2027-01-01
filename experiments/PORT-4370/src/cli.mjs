#!/usr/bin/env node
/**
 *   node src/cli.mjs <file.sol | directory>... [--format dts|mjs|ts|cjs] [--write] [--verify]
 *                    [--compiler solc] [--remap prefix=target]... [--package @tevm/contract]
 *
 * Prints modules, or writes `X.sol.d.ts` (`X.sol.<format>`) next to each source with --write.
 * --verify also runs solc (the `solc` package must be installed) and fails unless it agrees.
 */
import { globSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { createSession, FORMATS } from './index.mjs'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		format: { type: 'string', default: 'dts' },
		write: { type: 'boolean', default: false },
		verify: { type: 'boolean', default: false },
		compiler: { type: 'string', default: 'solc' },
		remap: { type: 'string', multiple: true, default: [] },
		package: { type: 'string', default: 'tevm/contract' },
	},
})
const format = FORMATS.find((candidate) => candidate === values.format)
if (!format || positionals.length === 0) {
	console.error('usage: cli.mjs <file.sol | directory>... [--format dts|mjs|ts|cjs] [--write] [--verify]')
	process.exit(64)
}
const remappings = Object.fromEntries(
	values.remap.map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]),
)
const files = positionals.flatMap((path) =>
	statSync(path).isDirectory()
		? globSync('**/*.sol', { cwd: path, exclude: (name) => name === 'node_modules' }).map((file) => resolve(path, file))
		: [resolve(path)],
)
const session = createSession({ remappings, contractPackage: /** @type {'tevm/contract'} */ (values.package) })
const verifier = values.verify ? (await import('./verify.mjs')).createVerifier(values.compiler) : undefined
let failed = 0
for (const file of files) {
	if (file.endsWith('.s.sol') || !statSync(file).isFile()) continue
	const { code, reason, files: read, artifacts } = session.generate(file, format)
	if (code === undefined) {
		failed++
		console.error(`needs solc: ${reason}`)
		continue
	}
	if (verifier) {
		const { status, errors } = await verifier.verify(file, session.sources(read), artifacts)
		if (status !== 'confirmed' && status !== 'reordered') {
			failed++
			console.error(`compiler ${status} ${file}\n${errors.join('\n')}`)
			continue
		}
	}
	if (values.write) writeFileSync(`${file}.${format === 'dts' ? 'd.ts' : format}`, code)
	else process.stdout.write(code)
}
await verifier?.close()
if (values.write || failed > 0) console.error(`${files.length - failed} of ${files.length} files generated`)
process.exitCode = failed > 0 ? 1 : 0
