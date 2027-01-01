// End-to-end check: hands each arm's config to the production bundler and the real solc, and
// reports whether the import a developer writes in TypeScript yields a typed contract.
// Usage: node compile.mjs <project-dir> <contract.sol>...
import fs from 'node:fs'
import path from 'node:path'
import { evidence, improved, today } from './src/arms.mjs'
import { SourceStore } from './src/graph.mjs'

const { bundler } = await import('@tevm/base-bundler')
const { default: solc } = await import('solc')

const [project, ...contracts] = process.argv.slice(2)
const dir = path.resolve(project)
process.chdir(dir)
const fao = { ...fs, ...fs.promises, exists: async (f) => fs.existsSync(f) }
const quiet = { ...console, error() {}, warn() {}, info() {}, log() {} }
// The bundler prints raw solc output and install hints. The outcome line reports the result.
for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {}
// Reads nothing and stores nothing, so each arm compiles from scratch.
const noCache = {
	readArtifactsSync() {},
	writeArtifactsSync() {},
	readDtsSync() {},
	writeDtsSync() {},
	readMjsSync() {},
	writeMjsSync() {},
}

for (const contract of contracts) {
	for (const [name, run] of Object.entries({ today, improved, evidence })) {
		const file = path.join(dir, contract)
		const { config } = run(dir, [file], new SourceStore())
		let outcome
		if (!config) outcome = 'FAIL config rejected'
		else {
			try {
				const result = bundler(config, quiet, fao, solc, noCache).resolveDtsSync(
					contract.replace(/^(?!\.)/, './'),
					dir,
					false,
					false,
				)
				const errors = (result.solcOutput?.errors ?? []).filter((e) => e.severity === 'error')
				const names = [...result.code.matchAll(/export const (\w+)/g)].map((m) => m[1])
				outcome = errors.length
					? `FAIL solc: ${errors[0].message}`
					: names.length
						? `OK typed exports: ${names.join(', ')}`
						: 'FAIL no artifacts'
			} catch (e) {
				outcome = `FAIL ${String(e?.message ?? e).split('\n')[0]}`
			}
		}
		process.stdout.write(`${contract}  ${name.padEnd(9)} ${outcome.replaceAll(dir, '.').slice(0, 200)}\n`)
	}
}
