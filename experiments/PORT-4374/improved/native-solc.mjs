/**
 * The strongest change to the current stack that keeps its design: the same object `createSolc()` returns, backed by
 * the static solc binary that the Solidity team publishes for x86-64 Linux instead of its WebAssembly build.
 * Pass it to `bundler(config, logger, fao, solc, cache, contractPackage)` and everything else stays the same.
 */
import { spawnSync } from 'node:child_process'

export const nativeSolc = (binary) => {
	const run = (args, input) => {
		const { status, signal, error, stdout, stderr } = spawnSync(binary, args, { input, maxBuffer: 2 ** 30 })
		if (error) throw error
		if (status !== 0) throw new Error(`${binary} failed with ${signal ?? status}: ${stderr}`)
		return stdout.toString()
	}
	let version
	return {
		version: () => {
			version ??= /Version: (\S+)/.exec(run(['--version']))[1]
			return version
		},
		compile: (input) => run(['--standard-json'], input),
	}
}
