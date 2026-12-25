import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe } from '../src/abi.mjs'
import { loadGraph } from '../src/graph.mjs'

export const solc = createRequire(import.meta.url)('solc')
export const root = fileURLToPath(new URL('..', import.meta.url))
export const SOLC_VERSION = /** @type {const} */ ([0, 8, 39])

const fixtures = new URL('./fixtures/', import.meta.url)
export const fixture = Object.fromEntries(
	readdirSync(fixtures).map((name) => [name, readFileSync(new URL(name, fixtures), 'utf8')]),
)

/** What solc says about `entry`. @param {Record<string, string>} files @param {string} entry */
export const bySolc = (files, entry) => {
	const sources = Object.fromEntries(Object.entries(files).map(([name, content]) => [name, { content }]))
	const output = JSON.parse(
		solc.compile(
			JSON.stringify({
				language: 'Solidity',
				sources,
				settings: { outputSelection: { '*': { '*': ['abi', 'userdoc'] } } },
			}),
		),
	)
	const errors = (output.errors ?? []).filter((/** @type {any} */ e) => e.severity === 'error')
	if (errors.length > 0) return { error: /** @type {string} */ (errors[0].formattedMessage) }
	const contracts = Object.entries(output.contracts?.[entry] ?? {})
	return {
		contracts: Object.fromEntries(
			contracts.map(([name, c]) => [
				name,
				{ abi: /** @type {any} */ (c).abi, userdoc: /** @type {any} */ (c).userdoc },
			]),
		),
	}
}

/** What the front end says about `entry`. @param {Record<string, string>} files @param {string} entry @param {object} [options] */
export const byFrontEnd = (files, entry, options = {}) =>
	describe(
		loadGraph(entry, {
			read: (p) => /** @type {string} */ (files[p]),
			isFile: (p) => p.replaceAll('\\', '/') in files,
			solcVersion: SOLC_VERSION,
			...options,
		}),
	)
