#!/usr/bin/env node
// The whole job: resolve a real contract, compile the graph with solc, and compare the bytecode.
//
//   node compile.mjs <directory with solc, solc5 (0.5.16), and solc6 (0.6.6)> <directory with npm packages> [reference engine]
//
// The oracle for Uniswap V2 is the bytecode that Uniswap publishes in its npm package.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const [compilers, packages, reference] = process.argv.slice(2).map((path) => resolve(path))
const single = require('../package/index.js')
const engines = { single, ...(reference ? { reference: require(reference) } : {}) }

const pair = join(packages, '@uniswap/v2-core/contracts/UniswapV2Pair.sol')
const published = JSON.parse(readFileSync(join(packages, '@uniswap/v2-core/build/UniswapV2Pair.json'), 'utf8'))
const jobs = [
	{ name: 'UniswapV2Pair', path: pair, compiler: 'solc5', runs: 999999, evm: 'istanbul', oracle: published.bytecode },
	// Negative control: other settings must not reproduce the published bytecode.
	{
		name: 'UniswapV2Pair',
		path: pair,
		compiler: 'solc5',
		runs: 1,
		evm: 'istanbul',
		oracle: published.bytecode,
		differs: true,
	},
	{
		name: 'UniswapV2Router02',
		path: join(packages, '@uniswap/v2-periphery/contracts/UniswapV2Router02.sol'),
		compiler: 'solc6',
	},
	{
		name: 'TimelockController',
		path: join(packages, '@openzeppelin/contracts/governance/TimelockController.sol'),
		compiler: 'solc',
	},
]

/** Blanks the metadata hash of solc 0.5.16. It covers the source paths, which depend on the checkout. */
const code = (bytecode) => {
	const parts = bytecode.replace(/^0x/, '').split(/(?<=a265627a7a72315820)[\da-f]{64}(?=64736f6c63430005100032)/)
	if (parts.length !== 2) throw new Error(`Expected one metadata hash, found ${parts.length - 1}`)
	return parts.join('-')
}

let failures = 0
for (const { name, path, compiler, runs = 200, evm, oracle, differs = false } of jobs) {
	const bytecodes = {}
	for (const [engine, { moduleFactoryJs }] of Object.entries(engines)) {
		try {
			const graph = await moduleFactoryJs(path, readFileSync(path, 'utf8'), [], [])
			const sources = Object.fromEntries(Object.values(graph).map((module) => [module.id, { content: module.code }]))
			const settings = {
				optimizer: { enabled: true, runs },
				...(evm ? { evmVersion: evm } : {}),
				outputSelection: { [path]: { [name]: ['evm.bytecode.object'] } },
			}
			const input = JSON.stringify({ language: 'Solidity', sources, settings })
			// No import callback: a file that the resolver missed is a compile error.
			const output = JSON.parse(require(join(compilers, 'node_modules', compiler)).compile(input))
			const errors = (output.errors ?? []).filter(({ severity }) => severity === 'error')
			if (errors.length > 0) throw new Error(errors[0].formattedMessage)
			bytecodes[engine] = output.contracts[path][name].evm.bytecode.object
			if (bytecodes[engine].length === 0) throw new Error('no bytecode')
			let check = ''
			if (oracle !== undefined) {
				const equal = code(bytecodes[engine]) === code(oracle)
				if (equal === differs) failures++
				check = `, ${equal ? 'equals' : 'differs from'} the published bytecode${differs ? ' (control, has to differ)' : ''}`
			}
			console.log(
				`${engine}: ${name}: ${Object.keys(graph).length} files, ${bytecodes[engine].length / 2} bytes${check}`,
			)
		} catch (error) {
			if (engine === 'single') failures++
			console.log(`${engine}: ${name}: FAILED: ${error.message.split('\n')[0]}`)
		}
	}
	if (bytecodes.reference !== undefined && bytecodes.reference !== bytecodes.single) failures++
}
console.log(
	`${process.arch} ${process.report.getReport().header.glibcVersionRuntime ?? 'musl'}, engine ${single.engine.kind}: ${failures} failures`,
)
process.exitCode = failures > 0 ? 1 : 0
