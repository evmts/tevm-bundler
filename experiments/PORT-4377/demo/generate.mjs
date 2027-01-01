#!/usr/bin/env node
// Turns the build output of a whole project into importable modules, on any Node, without a native addon.
//
//   node demo/generate.mjs <solc output or build-info.json> <out dir> [--formats=mjs,dts] [--no-bytecode] [--package=@tevm/contract]

import { generateProject } from '../src/node.mjs'

const flags = new Map()
const paths = []
for (const arg of process.argv.slice(2)) {
	if (arg.startsWith('--')) flags.set(...arg.slice(2).split(/=(.*)/s, 2))
	else paths.push(arg)
}
const [input, outDir] = paths
const unknown = [...flags.keys()].filter((flag) => !['formats', 'no-bytecode', 'package'].includes(flag))
if (paths.length !== 2 || unknown.length > 0) {
	console.error(
		'usage: generate.mjs <solc output or build-info.json> <out dir> [--formats=mjs,dts] [--no-bytecode] [--package=name]',
	)
	process.exit(2)
}

const started = process.hrtime.bigint()
try {
	const { files, contracts, inputBytes, outputBytes } = generateProject(input, outDir, {
		formats: (flags.get('formats') ?? 'mjs,dts').split(','),
		includeBytecode: !flags.has('no-bytecode'),
		contractPackage: flags.get('package') ?? '@tevm/contract',
	})
	const seconds = Number(process.hrtime.bigint() - started) / 1e9
	const mb = (bytes) => (bytes / 1e6).toFixed(1)
	console.log(`${contracts} contracts from ${files} source files: ${mb(inputBytes)} MB in, ${mb(outputBytes)} MB out`)
	console.log(
		`${seconds.toFixed(2)} s, peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB, ` +
			`${process.platform}-${process.arch} Node ${process.version}`,
	)
} catch (error) {
	console.error(`error: ${error.message}`)
	process.exitCode = 1
}
