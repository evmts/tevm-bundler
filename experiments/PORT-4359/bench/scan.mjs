// What WebAssembly adds over JavaScript, on the scan alone.
//
//   PORTABLE_PACKAGE=dist/freebsd-x64 SOLIDITY_MODULES=<node_modules> node bench/scan.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { solidityFiles } from '../corpus.mjs'
import { loadScanner } from '../scanner.mjs'
import { scan } from '../test/reference.mjs'

const scanner = loadScanner(join(resolve(process.env.PORTABLE_PACKAGE ?? 'dist/freebsd-x64'), 'core.wasm'))
const files = solidityFiles(resolve(process.env.SOLIDITY_MODULES ?? 'node_modules')).map((file) => readFileSync(file))
const texts = files.map((bytes) => bytes.latin1Slice())
const megabytes = files.reduce((total, bytes) => total + bytes.length, 0) / 1e6

let imports = 0
for (const [i, bytes] of files.entries()) {
	const expected = scan(texts[i])
	assert.deepEqual(scanner(bytes), expected)
	imports += (expected?.length ?? 0) / 2
}
const runs = {
	javascript: () => texts.forEach(scan),
	webassembly: () => files.forEach(scanner),
}
const samples = { javascript: [], webassembly: [] }
for (let round = 0; round < 21; round++) {
	for (const name of round % 2 ? ['javascript', 'webassembly'] : ['webassembly', 'javascript']) {
		const start = performance.now()
		runs[name]()
		samples[name].push(performance.now() - start)
	}
}
console.log(`${files.length} files, ${megabytes.toFixed(2)} MB, ${imports} imports, equal ranges`)
for (const [name, values] of Object.entries(samples)) {
	const median = values.sort((a, b) => a - b)[values.length >> 1]
	console.log(`${name}: median ${median.toFixed(2)} ms, ${(megabytes / (median / 1000)).toFixed(0)} MB/s`)
}
