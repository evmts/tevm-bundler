/**
 * The best case for Solar's WebAssembly build: no pipeline around it, imports already resolved and
 * sources already in memory. A real integration can approach these numbers but not beat them.
 *
 *   SOLAR_SOLJSON=/path/to/soljson.js node bench/solar-bare.mjs [runs] [file.sol]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EDITS = 15
const clock = () => performance.now()

if (process.argv[2] === '--cell') {
	const start = clock()
	const compiler = createRequire(import.meta.url)(/** @type {string} */ (process.env.SOLAR_SOLJSON))
	compiler.version()
	const load = clock() - start
	const input = readFileSync(0, 'utf8')
	const compile = (/** @type {number} */ edit) => {
		const text = input.replace('pragma', `/* ${edit} */ pragma`)
		const before = clock()
		const { contracts } = JSON.parse(compiler.compile(text))
		if (Object.keys(contracts).length === 0) throw new Error('nothing was compiled')
		return clock() - before
	}
	const first = compile(0)
	const edits = Array.from({ length: EDITS }, (_, i) => compile(i + 1)).sort((a, b) => a - b)
	console.log(
		[load, first, edits[Math.floor(EDITS / 2)], process.resourceUsage().maxRSS / 1024]
			.map((x) => x?.toFixed(1))
			.join('\t'),
	)
} else {
	const { createSession } = await import('../src/index.mjs')
	const { depsDir } = await import('./repo-hooks.mjs')
	const file = resolve(process.argv[3] ?? join(depsDir, 'node_modules/@openzeppelin/contracts/governance/Governor.sol'))
	const session = createSession()
	const sources = Object.entries(session.sources(session.analyze(file).files)).map(([path, { code }]) => [
		path,
		{ content: code },
	])
	const settings = { outputSelection: { [file]: { '*': ['abi', 'userdoc'] } } }
	const input = JSON.stringify({ language: 'Solidity', sources: Object.fromEntries(sources), settings })
	console.log('load ms\tfirst ms\tmedian edit ms\tpeak MB')
	for (let run = 0; run < Number(process.argv[2] ?? 5); run++) {
		// The shell keeps this process's peak memory out of the measurement, as in bench.mjs.
		const cell = ['-c', '"$@"; exit $?', 'sh', process.execPath, fileURLToPath(import.meta.url), '--cell']
		process.stdout.write(execFileSync('/bin/sh', cell, { input, encoding: 'utf8' }))
	}
}
