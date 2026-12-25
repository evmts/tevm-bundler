'use strict'
// Differential check: today's binding against the candidate, on every Solidity file below the
// given directories. Usage: node parity.cjs <today.node> <candidate dir> <dir>... [--remap k=v] [--lib d]
//
// `same` counts equal results and equal failures. `recovered` counts files the candidate
// accepts and today's parser rejects. `laxer` (accepts what today's
// resolver or reader refuses), `lost` and `different` must stay 0.

const { deepStrictEqual } = require('node:assert')
const { readdirSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const args = process.argv.slice(2)
const today = require(resolve(args.shift()))
const candidate = require(resolve(args.shift()))
const roots = []
const remappings = []
const libs = []
while (args.length) {
	const arg = args.shift()
	if (arg === '--remap') remappings.push(args.shift().split('='))
	else if (arg === '--lib') libs.push(args.shift())
	else roots.push(resolve(arg))
}

const files = []
const walk = (dir) => {
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, item.name)
		if (item.isDirectory()) walk(path)
		else if (item.isFile() && item.name.endsWith('.sol')) files.push(path)
	}
}
for (const root of roots) walk(root)

const attempt = async (f) => {
	try {
		return { ok: await f() }
	} catch (error) {
		return { error: error.message, code: error.code }
	}
}

const kind = (message) =>
	/ParseError/.test(message) ? 'syntax' : /PathResolutionError/.test(message) ? 'unresolved' : 'read'

const main = async () => {
	const report = {}
	const examples = {}
	for (const name of ['resolveImportsJs', 'moduleFactoryJs']) {
		const tally = { same: 0, sameFailure: 0, recovered: 0, laxer: 0, lost: 0, different: 0 }
		for (const file of files) {
			const code = readFileSync(file, 'utf8')
			const a = await attempt(() => today[name](file, code, remappings, libs))
			const b = await attempt(() => candidate[name](file, code, remappings, libs))
			let verdict
			if (a.ok && b.ok) {
				try {
					deepStrictEqual({ ...b.ok }, { ...a.ok })
					verdict = 'same'
				} catch {
					verdict = 'different'
				}
			} else if (a.error && b.error) verdict = 'sameFailure'
			else if (a.ok) verdict = 'lost'
			else verdict = kind(a.error) === 'syntax' ? 'recovered' : 'laxer'
			tally[verdict]++
			if (verdict !== 'same') {
				const cause = `${verdict}: ${a.error ? kind(a.error) : 'ok'} -> ${b.code ?? 'ok'}`
				examples[cause] ??= { count: 0, file }
				examples[cause].count++
			}
		}
		report[name] = tally
	}
	const libc = process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl'
	console.log(JSON.stringify({ node: process.version, libc, files: files.length, ...report, examples }, null, 1))
	process.exitCode = Object.values(report).some((tally) => tally.laxer + tally.lost + tally.different > 0) ? 1 : 0
}

main()
