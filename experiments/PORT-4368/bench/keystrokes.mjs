/**
 * Types while the Solidity file is being typed, one keystroke at a time.
 *
 *   node bench/keystrokes.mjs --modules <node_modules> [--step 1]
 *
 * `--step 4` samples every fourth keystroke. After each sample the live buffer goes to the
 * server, and two questions are asked: do the existing uses in `src/index.ts` still type-check,
 * and is the new declaration already usable? `today` calls the repository's own `resolveDtsSync`, which is what
 * `@tevm/ts-plugin` runs, and counts a throw as lost types because the plugin then serves
 * `export {}`. That grants today's design a save after every keystroke; in the editor it only
 * sees saved files.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createProject, LanguageServer, machine, modulesPath, ms, option, root, stats } from './lib.mjs'

const modules = modulesPath()
const step = Number(option('--step') ?? 1)
const vault = readFileSync(join(root, 'demo/contracts/Vault.sol'), 'utf8')
const index = readFileSync(join(root, 'demo/src/index.ts'), 'utf8')

/** The buffers of typing `text` at `at`, one more character each. */
const type = (at, text) => Array.from(text, (_, i) => vault.slice(0, at) + text.slice(0, i + 1) + vault.slice(at))
/** The buffers of deleting `text` backwards and typing it again. */
const retype = (text) => {
	const at = vault.indexOf(text)
	const kept = (length) => vault.slice(0, at) + text.slice(0, length) + vault.slice(at + text.length)
	const lengths = Array.from(text, (_, i) => i)
	return [...lengths.toReversed(), ...lengths.slice(1), text.length].map(kept)
}

const scenarios = {
	'new function': {
		buffers: type(
			vault.indexOf('    function pause()'),
			`    /// @notice Previews a rebalance
    function previewRebalance(address from, uint256 amount) external view returns (uint256 cost) {
        Strategy storage source = strategies[from];
        if (!source.active) {
            revert StrategyInactive(from);
        }
        cost = amount * source.weight / 10_000;
    }

`,
		),
		use: 'export const probe = vault.read.previewRebalance(owner, 1n)\n',
		today: /function previewRebalance\(/,
	},
	'new struct and getter': {
		buffers: type(
			vault.indexOf('    event StrategyAdded'),
			`    struct Limit {
        uint128 cap;
        uint64 updatedAt;
    }

    mapping(address => Limit) public limits;

`,
		),
		use: 'export const probe = vault.read.limits(owner)\n',
		today: /function limits\(/,
	},
	'extra parameter on a used function': {
		buffers: type(vault.indexOf(') external onlyRole(KEEPER_ROLE)'), ', bytes calldata data'),
		use: "export const probe = vault.write.harvest(owner, 1n, 0n, '0x')\n",
		today: /function harvest\([^)]*bytes data/,
	},
	'new field in a used struct': {
		buffers: type(vault.indexOf('bool active;') + 'bool active;'.length, ' uint64 updatedAt;'),
	},
	'retype an import': { buffers: retype(/import .*ERC4626\.sol";/.exec(vault)[0]) },
	'retype the base contracts': { buffers: retype('ERC4626, AccessControl, Pausable') },
	'retype a parameter': { buffers: retype('uint256 profit') },
}

const today = () => {
	const require = createRequire(join(modules, 'x.js'))
	const { bundler, createCache } = require(join(modules, '.solmap-baseline/pipeline.cjs'))
	const fs = require('node:fs')
	const project = createProject(modules, 'solc')
	const file = join(project, 'contracts/Vault.sol')
	const silent = { info() {}, log() {}, warn() {}, error() {} }
	const config = { remappings: {}, libs: [], jsonAsConst: [], foundryProject: false, cacheDir: '.tevm' }
	return (text) => {
		const files = { ...fs, readFileSync: (path, encoding) => (path === file ? text : fs.readFileSync(path, encoding)) }
		const plugin = bundler(
			config,
			silent,
			files,
			require('solc'),
			createCache('.tevm', { ...files, existsSync: (path) => !path.includes('.tevm') && fs.existsSync(path) }, project),
			'@tevm/contract',
		)
		const log = console.log
		console.log = () => {}
		try {
			return plugin.resolveDtsSync(file, project, false, false).code
		} catch {
			return undefined
		} finally {
			console.log = log
		}
	}
}

console.log(JSON.stringify(machine()))
const resolveToday = today()
const servers = {}
for (const arm of ['solmap', 'solc']) {
	const server = await LanguageServer.start(modules, createProject(modules, arm))
	server.open('src/index.ts', index)
	server.open('src/probe.ts', '')
	server.open('contracts/Vault.sol', vault, 'solidity')
	const errors = await server.diagnostics('src/index.ts')
	if (errors.length > 0) throw new Error(errors.join('\n'))
	servers[arm] = server
}
let version = 2
const arms = ['today', 'solc', 'solmap']
const totals = Object.fromEntries(arms.map((arm) => [arm, 0]))
const latency = { solmap: [], solc: [] }
const header = index.slice(0, index.indexOf('export'))
let samples = 0
const row = (...cells) => console.log(`| ${cells.join(' | ')} |`)
row(
	'Edit',
	'keystrokes',
	'sampled',
	...arms.map((arm) => `${arm}: without types`),
	...arms.map((arm) => `${arm}: new code usable after`),
)
row('---', ...Array(8).fill('---:'))
for (const [name, { buffers, use, today: declared }] of Object.entries(scenarios)) {
	const lost = Object.fromEntries(arms.map((arm) => [arm, 0]))
	const usable = {}
	const sampled = buffers
		.map((buffer, i) => [i + 1, buffer])
		.filter(([typed]) => typed % step === 0 || typed === buffers.length)
	for (const [typed, buffer] of sampled) {
		version++
		for (const [arm, server] of Object.entries(servers)) {
			const started = performance.now()
			server.change('contracts/Vault.sol', version, buffer)
			const errors = await server.diagnostics('src/index.ts')
			latency[arm].push(performance.now() - started)
			let ready = false
			if (use) {
				server.change('src/probe.ts', version, header + use)
				ready = (await server.diagnostics('src/probe.ts')).length === 0
				if (ready) usable[arm] ??= typed
			}
			// Once a new parameter exists, the old call is wrong, and saying so is correct.
			if (errors.length > 0 && !ready) lost[arm]++
		}
		const code = resolveToday(buffer)
		if (code === undefined) lost.today++
		else if (declared?.test(code)) usable.today ??= typed
	}
	samples += sampled.length
	for (const arm of arms) totals[arm] += lost[arm]
	row(
		name,
		buffers.length,
		sampled.length,
		...arms.map((arm) => lost[arm]),
		...arms.map((arm) => (use ? (usable[arm] ?? 'never') : '')),
	)
	version++
	for (const server of Object.values(servers)) {
		server.change('contracts/Vault.sol', version, vault)
		const errors = await server.diagnostics('src/index.ts')
		if (errors.length > 0) throw new Error(`${name} did not recover: ${errors.join('\n')}`)
	}
}
console.log()
row('Types from', 'samples without types, all edits', 'keystroke to diagnostics, median', 'p95')
row('---', '---:', '---:', '---:')
for (const arm of arms) {
	const { median, p95 } = latency[arm] ? stats(latency[arm]) : {}
	row(arm, `${totals[arm]} of ${samples}`, median ? ms(median) : 'only on save', p95 ? ms(p95) : '')
}
for (const server of Object.values(servers)) server.stop()
