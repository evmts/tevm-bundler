import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { runSync } from 'effect/Effect'
import solc from 'solc'
import { compileContractSync } from '../../../packages/compiler/src/compiler/compileContractsSync.js'
import { loadConfig } from '../../../packages/config/src/index.js'
import { scanSolidityImports } from '../../../packages/resolutions/src/utils/scanSolidityImports.js'
import { createFsHost } from '../src/hosts.js'
import { Linker, selectRemapping } from '../src/linker.js'
import { toStandardJson } from '../src/standardJson.js'

const require = createRequire(import.meta.url)
export const forge = path.join(path.dirname(require.resolve('@foundry-rs/forge-linux-amd64/package.json')), 'bin/forge')
const fao = { existsSync, readFileSync, writeFileSync, statSync, mkdirSync }
const quiet = { log() {}, info() {}, warn() {}, error() {} }
const SELECTION = { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'], '': ['ast'] } }

/**
 * @typedef {{ contracts: Record<string, { abi: any[], code: string }> }} Built
 * @typedef {{ foundry: boolean, withoutForge?: boolean }} Options
 */

/** Drops the trailing CBOR metadata, which hashes file paths. @param {string} code */
const withoutMetadata = (code) => code.slice(0, code.length - 2 * (Number.parseInt(code.slice(-4), 16) + 2))

/** @param {any} output @returns {Built} */
const collect = (output) => {
	const failure = output.errors?.find((/** @type {any} */ error) => error.severity === 'error')
	if (failure) throw new Error(`solc: ${failure.message}`)
	/** @type {Built['contracts']} */
	const contracts = {}
	for (const file of Object.values(output.contracts)) {
		for (const [name, contract] of Object.entries(/** @type {any} */ (file))) {
			contracts[name] = { abi: contract.abi, code: withoutMetadata(contract.evm.deployedBytecode.object) }
		}
	}
	return { contracts }
}

/** @param {unknown} input */
export const runSolc = (input) => JSON.parse(solc.compile(JSON.stringify(input)))

const configFor = (/** @type {string} */ root, /** @type {Options} */ { foundry, withoutForge }) => {
	if (!foundry) return { remappings: {}, libs: [], foundryProject: false, jsonAsConst: [], cacheDir: '.tevm' }
	const file = path.join(root, 'tevm.config.json')
	if (!existsSync(file)) {
		writeFileSync(file, JSON.stringify({ foundryProject: withoutForge ? 'forge-not-installed' : forge }))
	}
	return runSync(loadConfig(root))
}

/** What ships today: the unmodified `loadConfig` and `compileContractSync`. @param {string} root @param {Options} options */
export const original = (root, options) =>
	collect(
		compileContractSync('./src/App.sol', root, configFor(root, options), false, true, fao, quiet, solc).solcOutput,
	)

/** Every directory that is a library, at any depth. @param {string} root @param {string} [dir] @returns {string[]} */
const libraries = (root, dir = '') => {
	const lib = path.posix.join(dir, 'lib')
	if (!existsSync(path.join(root, lib))) return [dir]
	return [dir, ...readdirSync(path.join(root, lib)).flatMap((name) => libraries(root, `${lib}/${name}`))]
}

/**
 * The best result from the current design: still `forge` and prefix rules, but asked once per library
 * and applied with solc's context rule. It has no evidence step and no merging.
 * @param {string} root
 */
export const forgePerLibrary = (root) =>
	libraries(root).flatMap((dir) => {
		const cwd = path.join(root, dir)
		if (dir !== '' && !existsSync(path.join(cwd, 'foundry.toml'))) return []
		return execFileSync(forge, ['remappings'], { cwd, encoding: 'utf8' })
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const [key = '', target = ''] = line.split('=')
				const [prefix = '', context = ''] = key.split(':').reverse()
				const scope = dir === '' ? '' : `${dir}/`
				return { context: `${scope}${context}`, prefix, target: `${scope}${target}`, source: 'forge' }
			})
	})

/** @param {string} root @param {Options} options */
export const improved = (root, { foundry, withoutForge }) => {
	if (withoutForge) throw new Error('forge is not installed')
	if (!foundry) return original(root, { foundry })
	const remappings = forgePerLibrary(root)
	/** @type {Record<string, { content: string }>} */
	const sources = {}
	const queue = ['src/App.sol']
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (sources[file]) continue
		const content = readFileSync(path.join(root, file), 'utf8')
		sources[file] = { content }
		for (const { path: spec } of scanSolidityImports(content)) {
			const name = spec.startsWith('.') ? path.posix.join(path.posix.dirname(file), spec) : spec
			const match = selectRemapping(remappings, file, name)
			queue.push(match ? `${match.target}${name.slice(match.prefix.length)}` : name)
		}
	}
	return collect(
		runSolc({
			language: 'Solidity',
			sources,
			settings: {
				remappings: remappings.map(({ context, prefix, target }) => `${context}:${prefix}=${target}`),
				outputSelection: SELECTION,
			},
		}),
	)
}

/** The experiment. It never reads `options`. @param {string} root */
export const candidate = (root) =>
	collect(
		runSolc(toStandardJson(new Linker(createFsHost(root)).linkSync(['src/App.sol']), { outputSelection: SELECTION })),
	)

export { configFor, libraries, quiet, SELECTION }
