#!/usr/bin/env node
// The user's task from a fresh process: get the graph, edit a dependency without saving, save it.
//   node demo.mjs [--solc]      also compiles the graph with the solc version that @tevm/solc pins
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const project = mkdtempSync(path.join(tmpdir(), 'solgraph-demo-'))
mkdirSync(path.join(project, 'src'))
cpSync(path.join(here, 'bench/Vault.sol'), path.join(project, 'src/Vault.sol'))
writeFileSync(
	path.join(project, 'src/Fees.sol'),
	'pragma solidity ^0.8.24;\nlibrary Fees { uint256 constant BPS = 30; }\n',
)
symlinkSync(path.join(here, 'node_modules'), path.join(project, 'node_modules'))

const entry = path.join(project, 'src/Vault.sol')
const fees = path.join(project, 'src/Fees.sol')
const code = `${readFileSync(entry, 'utf8')}\nimport {Fees} from "./Fees.sol";\n`
const timed = (label, run) => {
	const start = performance.now()
	const result = run()
	console.log(`${(performance.now() - start).toFixed(2).padStart(8)} ms  ${label(result)}`)
	return result
}
const { backend, createGraph } = timed(
	({ backend }) => `load the package, backend: ${JSON.stringify(backend)}`,
	() => createRequire(import.meta.url)('./index.js'),
)
const graph = createGraph()
const bps = (modules) => /BPS = (\d+)/.exec(modules.get(fees).code)[1]
timed(
	(modules) => `first graph: ${modules.size} modules, BPS = ${bps(modules)}`,
	() => graph.modules(entry, code),
)
timed(
	(modules) => `unsaved, half-typed buffer: BPS = ${bps(modules)}`,
	() =>
		graph.modules(entry, code, {
			[fees]: 'pragma solidity ^0.8.24;\nlibrary Fees { uint256 constant BPS = 45; function half(',
		}),
)
timed(
	(modules) => `buffer closed without saving: BPS = ${bps(modules)}`,
	() => graph.modules(entry, code),
)
writeFileSync(fees, 'pragma solidity ^0.8.24;\nlibrary Fees { uint256 constant BPS = 60; }\n')
timed(
	(modules) => `file saved: BPS = ${bps(modules)}`,
	() => graph.modules(entry, code),
)
console.log(
	`${process.platform}-${process.arch}, node ${process.version}, ${backend.name}`,
	JSON.stringify(graph.stats()),
)
if (process.argv.includes('--solc')) {
	const solc = timed(
		(compiler) => `load solc ${compiler.version()}`,
		() => createRequire(import.meta.url)('solc'),
	)
	const sources = Object.fromEntries(
		[...graph.modules(entry, code)].map(([id, module]) => [id, { content: module.code }]),
	)
	const settings = {
		evmVersion: 'cancun',
		metadata: { appendCBOR: false },
		outputSelection: { [entry]: { Vault: ['evm.bytecode.object'] } },
	}
	timed(
		(output) => {
			const errors = (output.errors ?? []).filter(({ severity }) => severity === 'error')
			const { object } = output.contracts?.[entry]?.Vault.evm.bytecode ?? { object: '' }
			const hash = createHash('sha256').update(object).digest('hex')
			return `compile: ${errors.length} errors, ${object.length / 2} bytes of bytecode, sha256 ${hash.slice(0, 16)}`
		},
		() => JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings }))),
	)
}
