import solc from 'solc'
import { vi } from 'vitest'
import manifest from '../package.json' with { type: 'json' }
import {
	createSolc,
	releases,
	type Solc,
	type SolcContractOutput,
	type SolcInputDescription,
	type SolcOutput,
	type SolcOutputSelection,
	type SolcSettings,
	solcCompile,
} from './index.js'

export const file = 'Entry.sol'
export const header = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'
export const selection: SolcOutputSelection = { '*': { '*': ['abi'] } }
export function source(body: string): string {
	return `${header + body}\n`
}
export function input(
	body: string,
	outputSelection: SolcOutputSelection = selection,
	options: Partial<SolcSettings> = {},
): SolcInputDescription<'Solidity'> {
	return {
		language: 'Solidity',
		sources: { [file]: { content: source(body) } },
		settings: { outputSelection, ...options },
	}
}
export function compile(
	body: string,
	outputSelection: SolcOutputSelection = selection,
	options: Partial<SolcSettings> = {},
): SolcOutput {
	return solcCompile(solc, input(body, outputSelection, options))
}
export function artifact(output: SolcOutput, name = 'Entry', path = file): SolcContractOutput {
	const value = output.contracts?.[path]?.[name]
	if (!value) throw new Error(`Missing ${name} in ${path}: ${JSON.stringify(output.errors)}`)
	return value
}
export function local(): Promise<Solc> {
	const release = manifest.dependencies.solc as keyof typeof releases
	if (!solc.version().startsWith(`${releases[release].slice(1)}.`)) throw new Error('Bundled compiler unavailable')
	const guard = vi.spyOn(solc, 'loadRemoteVersion').mockImplementation(() => {
		throw new Error('Only the local compiler is allowed')
	})
	try {
		return createSolc(release)
	} finally {
		guard.mockRestore()
	}
}
