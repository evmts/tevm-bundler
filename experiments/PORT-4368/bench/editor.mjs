/**
 * What an editor user waits for: change a Solidity buffer, then see TypeScript agree.
 *
 *   node bench/editor.mjs --modules <node_modules> [--rounds 40]
 *
 * Each round renames one Solidity function and its TypeScript use, and times the round trip
 * from the change to diagnostics. The answer must be "no errors", which only a server that
 * has seen the new name can give. The servers run side by side and take turns.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createProject, LanguageServer, machine, modulesPath, ms, option, root, stats, wasmPath } from './lib.mjs'

const modules = modulesPath()
const rounds = Number(option('--rounds') ?? 40)
const vault = readFileSync(join(root, 'demo/contracts/Vault.sol'), 'utf8')
const index = readFileSync(join(root, 'demo/src/index.ts'), 'utf8')
const solidity = (name) =>
	vault.replace(
		'function pause()',
		`function ${name}(uint256 amount) external view returns (uint256) { return amount + totalAllocated; }\n\n    function pause()`,
	)
const typescript = (name) => `${index}export const probe = vault.read.${name}(1n)\n`

/** Resident memory of the mapper processes below `pid`. */
const mapperMemory = (pid) => {
	const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='])
		.toString()
		.trim()
		.split('\n')
		.map((line) => line.trim().split(/\s+/).map(Number))
	const below = (parent) => rows.filter(([, ppid]) => ppid === parent).flatMap((row) => [row, ...below(row[0])])
	return below(pid).reduce((sum, [, , rss]) => sum + rss, 0) / 1024
}

console.log(JSON.stringify(machine()))
const arms = {}
const names = ['solmap', ...(existsSync(wasmPath()) ? ['wasm'] : []), 'solc']
for (const arm of names) {
	const project = createProject(modules, arm)
	const started = performance.now()
	const server = await LanguageServer.start(modules, project)
	server.open('src/index.ts', typescript('probe0'))
	server.open('contracts/Vault.sol', solidity('probe0'), 'solidity')
	const errors = await server.diagnostics('src/index.ts')
	if (errors.length > 0) throw new Error(`${arm}: ${errors.join('\n')}`)
	arms[arm] = { server, first: performance.now() - started, samples: [] }
}
for (let round = 1; round <= rounds + 3; round++) {
	for (const arm of round % 2 ? names : names.toReversed()) {
		const { server, samples } = arms[arm]
		const name = `probe${round}`
		const started = performance.now()
		server.change('contracts/Vault.sol', round + 1, solidity(name))
		server.change('src/index.ts', round + 1, typescript(name))
		const errors = await server.diagnostics('src/index.ts')
		const elapsed = performance.now() - started
		if (errors.length > 0) throw new Error(`${arm} round ${round}: ${errors.join('\n')}`)
		if (round > 3) samples.push(elapsed)
	}
}
console.log(
	`\n| Types from | server start to first types | edit to types, median | p95 | max | mapper memory |\n| --- | ---: | ---: | ---: | ---: | ---: |`,
)
for (const [arm, { server, first, samples }] of Object.entries(arms)) {
	const { median, p95, max } = stats(samples)
	const memory = mapperMemory(server.process.pid)
	console.log(`| ${arm} | ${ms(first)} | ${ms(median)} | ${ms(p95)} | ${ms(max)} | ${memory.toFixed(0)} MB |`)
	server.stop()
}
console.log(`n=${rounds} edits per server`)
