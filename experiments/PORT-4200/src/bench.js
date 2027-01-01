/** Prints one JSON object. Timings are interleaved and shuffled by round. Counts are exact. */
import * as fs from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { arms, buildCached, compile, improved, sealed, solc, today } from './arms.js'
import { create2, functions, rebuildFromRepository, stripMetadata } from './checks.js'
import { forgeBuild, freshDir, solidityFiles, vaultProject, write } from './fixtures.js'

const ROUNDS = Number(process.env['ROUNDS'] ?? 30)
const alice = vaultProject(freshDir('alice'))
const bob = vaultProject(write(join(freshDir('bob'), 'ci/deeper/checkout'), { '.keep': '' }))
const repository = solidityFiles(alice.root)

const summary = (/** @type {number[]} */ samples) => {
	const s = [...samples].sort((a, b) => a - b)
	const at = (/** @type {number} */ q) => Number((s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0).toFixed(2))
	return { median: at(0.5), p95: at(0.95), n: s.length }
}
const timed = (/** @type {() => unknown} */ run) => {
	const start = performance.now()
	run()
	return performance.now() - start
}

/** @type {Record<string, any>} */
const results = {}
const forge = process.env['FORGE_BIN']
/** @type {ReturnType<typeof forgeBuild> | undefined} */
let reference
for (const arm of [sealed, improved, today]) {
	const a = arm.build(alice)
	const b = arm.build(bob)
	const vault = a.output.contracts[a.entry].Vault
	const other = b.output.contracts[b.entry].Vault
	if (forge) reference ??= forgeBuild(alice, forge, { evmVersion: JSON.parse(vault.metadata).settings.evmVersion })
	let landed = 0
	let total = 0
	for (const [name, { ast }] of Object.entries(a.output.sources)) {
		const raw = fs.readFileSync(/** @type {Record<string, string>} */ (a.files)[name] ?? '', 'utf8')
		for (const fn of functions(ast)) {
			total++
			if (raw.slice(arm.locate(a, name, fn.start)).startsWith(`function ${fn.name}`)) landed++
		}
	}
	const deployer = '4e59b44847b379578588920ca78fbf26c0b4956c'
	const address = (/** @type {any} */ c) =>
		create2(deployer, '0'.repeat(64), `${c.evm.bytecode.object}${'0'.repeat(63)}1`)
	const { missing } = rebuildFromRepository(vault.metadata, repository)
	const runtime = vault.evm.deployedBytecode.object
	results[arm.name] = {
		sameBytecodeInTwoCheckouts: vault.evm.bytecode.object === other.evm.bytecode.object,
		create2: [address(vault), address(other)],
		equalsForge: reference ? vault.evm.bytecode.object === reference.creation : 'unmeasured: FORGE_BIN not set',
		executableCodeEqualsForge: reference ? stripMetadata(runtime) === stripMetadata(reference.runtime) : 'unmeasured',
		sourcesNotFoundInRepository: `${missing.length}/${Object.keys(a.input.sources).length}`,
		machinePathsInCompilerInput: JSON.stringify(a.input).split(alice.root).length - 1,
		definitionsLanded: `${landed}/${total}`,
	}
}

/** @type {Record<string, number[]>} */
const resolveMs = Object.fromEntries(arms.map((arm) => [arm.name, []]))
for (let round = -5; round < ROUNDS; round++) {
	for (const arm of [...arms].sort(() => Math.random() - 0.5)) {
		const ms = timed(() => arm.resolve(alice))
		if (round >= 0) resolveMs[arm.name]?.push(ms)
	}
}
const input = sealed.input(sealed.resolve(alice))
const solcMs = Array.from({ length: 5 }, () => timed(() => compile(input)))

// A teammate or CI job builds the same commit in another directory, with one shared cache.
/** @type {Map<string, string>} */
const cache = new Map()
buildCached(input, cache)
/** @type {number[]} */
const secondCheckout = []
let hits = 0
for (let i = 0; i < 10; i++) {
	secondCheckout.push(
		timed(() => {
			if (buildCached(sealed.input(sealed.resolve(bob)), cache).hit) hits++
		}),
	)
}
const todayInput = today.build(alice).input
const todayCache = new Map()
buildCached(todayInput, todayCache)
const todaySecond = buildCached(today.build(bob).input, todayCache)
const improvedCache = new Map()
buildCached(improved.build(alice).input, improvedCache)
const improvedSecond = buildCached(improved.build(bob).input, improvedCache)

console.log(
	JSON.stringify(
		{
			environment: {
				node: process.version,
				cpu: cpus()[0]?.model,
				cores: cpus().length,
				solc: solc.version(),
				forge: Boolean(forge),
			},
			outcomes: results,
			resolveMs: Object.fromEntries(Object.entries(resolveMs).map(([name, samples]) => [name, summary(samples)])),
			solcMs: summary(solcMs),
			sharedCache: {
				sealed: { hits: `${hits}/10`, secondCheckoutMs: summary(secondCheckout) },
				today: { hit: todaySecond.hit },
				improved: { hit: improvedSecond.hit },
			},
		},
		null,
		2,
	),
)
