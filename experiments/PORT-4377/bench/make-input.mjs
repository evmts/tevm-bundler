// Compiles every OpenZeppelin contract with solc-js and writes a Hardhat-style build-info file.
//
//   node bench/make-input.mjs <dir with node_modules/{solc,@openzeppelin/contracts}> <out.json> [copies]
//
// `copies` repeats the project under `pkg<n>/` prefixes to stand in for a larger monorepo. The compiler
// output is cached next to the output file, so making another size does not compile again.

import { once } from 'node:events'
import { createWriteStream, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const [modulesDir, outFile, copies = '1'] = process.argv.slice(2)
const root = resolve(modulesDir, 'node_modules/@openzeppelin/contracts')
const cache = join(dirname(resolve(outFile)), 'openzeppelin-solc-output.json')

if (!existsSync(cache)) {
	const solc = createRequire(join(resolve(modulesDir), 'x.js'))('solc')
	const names = readdirSync(root, { recursive: true })
		.filter((f) => f.endsWith('.sol'))
		.sort()
	const sources = Object.fromEntries(
		names.map((f) => [
			`@openzeppelin/contracts/${f.replace(/\\/g, '/')}`,
			{ content: readFileSync(join(root, f), 'utf8') },
		]),
	)
	// Hardhat's default output selection.
	const outputSelection = {
		'*': {
			'': ['ast'],
			'*': [
				'abi',
				'evm.bytecode',
				'evm.deployedBytecode',
				'evm.methodIdentifiers',
				'metadata',
				'devdoc',
				'userdoc',
				'storageLayout',
				'evm.gasEstimates',
			],
		},
	}
	const input = {
		language: 'Solidity',
		sources,
		settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun', outputSelection },
	}
	const output = JSON.parse(solc.compile(JSON.stringify(input)))
	const errors = (output.errors ?? []).filter((e) => e.severity === 'error')
	if (errors.length > 0) throw new Error(errors.map((e) => e.formattedMessage).join('\n'))
	writeFileSync(cache, JSON.stringify({ version: solc.version(), input, output }))
}

const { version, input, output } = JSON.parse(readFileSync(cache, 'utf8'))
const file = createWriteStream(outFile)
const write = async (text) => {
	if (!file.write(text)) await once(file, 'drain')
}
await write(
	`{"_format":"hh-sol-build-info-1","solcLongVersion":${JSON.stringify(version)},"input":${JSON.stringify(input)},"output":{"errors":[],`,
)
for (const [n, section] of ['sources', 'contracts'].entries()) {
	await write(`${n > 0 ? ',' : ''}"${section}":{`)
	const members = Object.entries(output[section]).map(([name, value]) => [name, JSON.stringify(value)])
	for (let copy = 0; copy < Number(copies); copy++) {
		for (const [i, [name, value]] of members.entries()) {
			const key = Number(copies) === 1 ? name : `pkg${copy}/${name}`
			await write(`${copy + i > 0 ? ',' : ''}${JSON.stringify(key)}:${value}`)
		}
	}
	await write('}')
}
file.end('}}')
await once(file, 'close')
const count = Object.values(output.contracts).reduce((n, c) => n + Object.keys(c).length, 0) * Number(copies)
console.log(
	JSON.stringify({
		file: outFile,
		bytes: file.bytesWritten,
		sources: Object.keys(output.sources).length * Number(copies),
		contracts: count,
	}),
)
