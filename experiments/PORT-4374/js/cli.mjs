#!/usr/bin/env node
/**
 * Writes a declaration (or module) file for every Solidity file below the given paths.
 *
 *   node js/cli.mjs [--format dts|mjs|cjs|ts] [--out <dir>] [--keccak <module>] <file or directory>...
 *
 * Without --out it only checks that every file can be generated. Files the engine declines are listed and exit with 2,
 * syntax errors exit with 1.
 */
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createImporter } from './index.mjs'
import { loadSelector, solidityFiles } from './support.mjs'

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { format: { type: 'string', default: 'dts' }, out: { type: 'string' }, keccak: { type: 'string' } },
})
const importer = createImporter({ selector: values.keccak && (await loadSelector(values.keccak)) })
const extension = { dts: '.d.ts', mjs: '.mjs', cjs: '.cjs', ts: '.ts' }[values.format]
const count = { written: 0, empty: 0, declined: 0, failed: 0 }
const started = performance.now()
for (const root of positionals.map((p) => path.resolve(p))) {
	const base = statSync(root).isDirectory() ? root : path.dirname(root)
	for (const file of base === root ? solidityFiles(root) : [root]) {
		let code
		try {
			code = importer.generate(file, values.format).code
		} catch (error) {
			if (error.message.startsWith('no contracts in')) count.empty++
			else {
				count[error.code === 'TEVM_DECLINED' ? 'declined' : 'failed']++
				console.error(`${error.code ?? 'ERROR'}: ${error.message}`)
			}
			continue
		}
		count.written++
		if (!values.out) continue
		const target = path.join(values.out, path.relative(base, file) + extension)
		mkdirSync(path.dirname(target), { recursive: true })
		writeFileSync(target, code)
	}
}
console.log(
	JSON.stringify({
		...count,
		ms: Math.round(performance.now() - started),
		engineMB: Math.round(importer.memory() / 1e6),
	}),
)
process.exitCode = count.failed ? 1 : count.declined ? 2 : 0
