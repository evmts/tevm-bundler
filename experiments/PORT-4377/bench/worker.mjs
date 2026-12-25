// Runs one generator once over a build-info file and prints one JSON line. Started by bench/run.mjs.
//
//   node bench/worker.mjs <variant> <input.json> <out dir>
//
// Addon locations come from the environment, because none of them is on npm:
//   TEVM_PUBLISHED   index.js of the published @tevm/runtime-rs
//   TEVM_RUNTIME_RS  index.js of runtime-rs next to an addon built for this host
//   TEVM_IMPROVED    addon built from ../improved-native for this host
//   TEVM_RUNTIME_JS  directory whose node_modules has @tevm/runtime and effect

import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { generateProject } from '../src/node.mjs'

const [variant, input, outDir] = process.argv.slice(2)
const require = createRequire(import.meta.url)
const formats = ['mjs', 'dts']
const fromEnv = (name) => resolve(process.env[name] ?? `${name} is not set`)

/** How a caller uses the string API today: load the build-info, then pass each file's contracts. */
const perFile = (generate) => {
	const { output } = JSON.parse(readFileSync(input, 'utf8'))
	const written = []
	mkdirSync(outDir, { recursive: true })
	for (const contracts of Object.values(output.contracts)) {
		if (Object.keys(contracts).length === 0) continue
		for (const format of formats) {
			const path = join(outDir, `${written.length >> 1}.${format}`)
			writeFileSync(path, generate(contracts, format))
			written.push(path)
		}
	}
	return written
}

const improved = (wholeFile) => () => {
	const names = require(fromEnv('TEVM_IMPROVED')).generateProject(input, outDir, formats, true, wholeFile)
	return names.flatMap((_, i) => formats.map((format) => join(outDir, `${i}.${format}`)))
}

const variants = {
	published() {
		const { generateRuntimeJs } = require(fromEnv('TEVM_PUBLISHED'))
		return perFile((contracts, format) => generateRuntimeJs(JSON.stringify(contracts), format, true, '@tevm/contract'))
	},
	original() {
		const { generateRuntimeJs } = require(fromEnv('TEVM_RUNTIME_RS'))
		return perFile((contracts, format) => generateRuntimeJs(JSON.stringify(contracts), format, true, '@tevm/contract'))
	},
	'bundler-js'() {
		const from = createRequire(join(fromEnv('TEVM_RUNTIME_JS'), 'x.js'))
		const { runSync } = from('effect/Effect')
		const { generateRuntime } = from('@tevm/runtime')
		return perFile((contracts, format) => runSync(generateRuntime(contracts, format, true, '@tevm/contract')))
	},
	'improved-stream': improved(false),
	'improved-whole': improved(true),
	candidate() {
		generateProject(input, outDir, { formats, includeBytecode: true })
		const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
		return Object.values(manifest).flatMap(({ modules }) => formats.map((format) => join(outDir, modules[format])))
	},
}

const cpu = process.cpuUsage()
const started = process.hrtime.bigint()
const files = variants[variant]()
const ms = Number(process.hrtime.bigint() - started) / 1e6
const { user, system } = process.cpuUsage(cpu)
const cpuMs = (user + system) / 1000
const peakMB = process.resourceUsage().maxRSS / 1024

const hash = createHash('sha256')
const chunk = Buffer.alloc(1 << 20)
let bytes = 0
for (const file of files) {
	const fd = openSync(file, 'r')
	for (let n; (n = readSync(fd, chunk)) > 0; bytes += n) hash.update(chunk.subarray(0, n))
	closeSync(fd)
}
const host = `${process.platform}-${process.arch} ${process.version}`
console.log(
	JSON.stringify({
		host,
		variant,
		ms,
		cpuMs,
		peakMB,
		modules: files.length,
		bytes,
		digest: hash.digest('hex').slice(0, 16),
	}),
)
