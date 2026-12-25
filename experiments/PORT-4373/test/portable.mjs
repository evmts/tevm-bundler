// Prints where it runs and a hash of everything it generates. Equal hashes mean equal output.
//   node portable.mjs DIR...
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createSolface } from '../js/index.mjs'

const files = process.argv.slice(2).flatMap((dir) =>
	fs
		.readdirSync(dir, { recursive: true })
		.map(String)
		.filter((f) => f.endsWith('.sol'))
		.map((f) => path.resolve(dir, f)),
)
const hash = createHash('sha256')
const start = performance.now()
const solface = createSolface(fs.readFileSync(new URL('../solface.wasm', import.meta.url)))
let modules = 0
let bytes = 0
for (const format of ['mjs', 'cjs', 'ts', 'dts', 'json']) {
	for (const [, { code }] of Object.entries(solface.generate(files.sort(), { format, pragma: 'any' }))) {
		if (code === undefined) continue
		modules++
		bytes += Buffer.byteLength(code)
		hash.update(code)
	}
}
const report = process.report?.getReport?.()
const libc = report?.header?.glibcVersionRuntime ? `glibc ${report.header.glibcVersionRuntime}` : 'no glibc'
console.log(
	JSON.stringify({
		runtime: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.version}`,
		arch: process.arch,
		libc,
		files: files.length,
		modules,
		bytes,
		sha256: hash.digest('hex'),
		ms: Math.round(performance.now() - start),
	}),
)
