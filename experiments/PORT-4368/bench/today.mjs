/**
 * Today's design as shipped: TypeScript 6 tsserver with this repository's `@tevm/ts-plugin`.
 *
 *   node bench/today.mjs --modules <node_modules> [--rounds 10]
 *
 * The plugin cannot load in TypeScript 7, which has no JavaScript API. It reads Solidity from
 * disk, so a round saves the file and asks for diagnostics until the new name is known.
 */
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createProject, machine, modulesPath, ms, option, root, stats } from './lib.mjs'

const modules = modulesPath()
const rounds = Number(option('--rounds') ?? 10)
const vault = readFileSync(join(root, 'demo/contracts/Vault.sol'), 'utf8')
const index = readFileSync(join(root, 'demo/src/index.ts'), 'utf8')
const solidity = (name) =>
	vault.replace(
		'function pause()',
		`function ${name}(uint256 amount) external view returns (uint256) { return amount + totalAllocated; }\n\n    function pause()`,
	)
const typescript = (name) => `${index}export const probe = vault.read.${name}(1n)\n`

class TsServer {
	#sequence = 0
	#waiting = new Map()
	#text = ''
	constructor(project) {
		// tsserver looks for plugins next to TypeScript, so editors name the project as well.
		const args = ['--disableAutomaticTypingAcquisition', '--pluginProbeLocations', project]
		this.process = spawn(process.execPath, [join(modules, 'typescript/lib/tsserver.js'), ...args], {
			cwd: project,
			stdio: ['pipe', 'pipe', 'ignore'],
		})
		this.process.stdout.setEncoding('utf8').on('data', (chunk) => {
			this.#text += chunk
			const lines = this.#text.split('\n')
			this.#text = lines.pop()
			for (const line of lines) {
				if (!line.startsWith('{')) continue
				const message = JSON.parse(line)
				if (message.type === 'response') this.#waiting.get(message.request_seq)?.(message)
			}
		})
	}
	notify(command, args) {
		this.process.stdin.write(
			`${JSON.stringify({ seq: ++this.#sequence, type: 'request', command, arguments: args })}\n`,
		)
	}
	request(command, args) {
		return new Promise((done) => {
			this.#waiting.set(this.#sequence + 1, done)
			this.notify(command, args)
		})
	}
	async errors(file) {
		const { body } = await this.request('semanticDiagnosticsSync', { file })
		return body.map(({ code, text }) => `TS${code}: ${text.split('\n')[0]}`)
	}
}

console.log(JSON.stringify(machine()))
const project = createProject(modules, 'none')
const file = join(project, 'src/index.ts')
const contract = join(project, 'contracts/Vault.sol')
const reopen = (content) => {
	server.notify('close', { file })
	server.notify('open', { file, fileContent: content })
}
const until = async (accept, limit = 15_000) => {
	const started = performance.now()
	for (;;) {
		const errors = await server.errors(file)
		if (accept(errors)) return performance.now() - started
		if (performance.now() - started > limit) return Number.NaN
		await sleep(5)
	}
}

const started = performance.now()
const server = new TsServer(project)
server.notify('open', { file, fileContent: index })
const initial = await server.errors(file)
if (initial.length > 0) throw new Error(initial.join('\n'))
console.log(`server start to first types: ${ms(performance.now() - started)}`)

const samples = []
for (let round = 0; round <= rounds; round++) {
	reopen(typescript(`probe${round}`))
	await server.errors(file)
	writeFileSync(contract, solidity(`probe${round}`))
	const elapsed = await until((errors) => errors.length === 0)
	if (round > 0) samples.push(elapsed)
}
const { median, p95, max } = stats(samples)
console.log(`save to types: median ${ms(median)}, p95 ${ms(p95)}, max ${ms(max)}, n=${rounds}`)

reopen(index)
await server.errors(file)
writeFileSync(contract, vault.replace('function pause()', 'function half(uint\n\n    function pause()'))
await until((errors) => errors.length > 0, 5_000)
console.log(`after saving one half-typed function: ${JSON.stringify(await server.errors(file))}`)
server.process.kill()
