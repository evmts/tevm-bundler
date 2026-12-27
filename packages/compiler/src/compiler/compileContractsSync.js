import { moduleFactory } from '@tevm/resolutions'
import { runSync } from 'effect/Effect'
import resolve from 'resolve'
import { formatPath } from '../utils/formatPath.js'
import { invariant } from '../utils/invariant.js'
import { compileEntry } from './createSolcInput.js'

/**
 * Resolve a Solidity entry through the same file adapter used by compilation.
 * @param {string} filePath
 * @param {string} basedir
 * @param {import('../types.js').FileAccessObject} fao
 */
export const resolveEntryPathSync = (filePath, basedir, fao) =>
	formatPath(
		resolve.sync(filePath, {
			basedir,
			readFileSync: (file) => fao.readFileSync(file, 'utf8'),
			isFile: (file) => fao.existsSync(file),
		}),
	)

/**
 * Compile the Solidity contract and return its ABI.
 *
 * @template {boolean} TIncludeAsts
 * @template {boolean} TIncludeBytecode
 * @param {string} filePath
 * @param {string} basedir
 * @param {import('@tevm/config').ResolvedCompilerConfig} config
 * @param {TIncludeAsts} includeAst
 * @param {TIncludeBytecode} includeBytecode
 * @param {import('../types.js').FileAccessObject} fao
 * @param {import('../types.js').Logger} logger
 * @param {any} solc
 * @returns {import('../types.js').CompiledContracts}
 * @example
 * const { artifacts, modules } = compileContractSync(
 *  './contracts/MyContract.sol',
 *  __dirname,
 *  config,
 *  true,
 *  await import('fs'),
 *  logger,
 *  )
 */
export function compileContractSync(filePath, basedir, config, includeAst, includeBytecode, fao, logger, solc) {
	const resolvedFilePath = resolveEntryPathSync(filePath, basedir, fao)
	const moduleMap = runSync(
		moduleFactory(
			resolvedFilePath,
			fao.readFileSync(resolvedFilePath, 'utf8'),
			config.remappings,
			config.libs,
			fao,
			true,
		),
	)
	const entryModule = moduleMap.get(resolvedFilePath)
	invariant(entryModule, 'Entry module should exist')

	/** @type {Record<string, import('../types.js').ModuleInfo>} */
	const modules = {}

	const stack = [entryModule]
	while (stack.length !== 0) {
		const m = stack.pop()
		invariant(m, 'Module should exist')
		if (m.id in modules) {
			continue
		}
		modules[m.id] = m
		for (const dep of m.importedIds) {
			stack.push(/** @type {import("../types.js").ModuleInfo} */ (moduleMap.get(dep)))
		}
	}

	const sources = Object.fromEntries(
		Object.entries(modules).map(([id, module]) => {
			const code =
				/** @type {string} */
				(module.code)
			return [id, { content: code }]
		}),
	)

	const { input: solcInput, output: solcOutput } = compileEntry(solc, sources, includeAst, includeBytecode)

	const diagnostics = solcOutput?.errors ?? []
	const warnings = diagnostics.filter(({ severity }) => severity === 'warning')
	const isErrors = diagnostics.some(({ severity }) => severity !== 'warning' && severity !== 'info')

	if (isErrors) {
		logger.error('Compilation errors:', /** @type {any}*/ (solcOutput?.errors))
		throw new Error('Compilation failed')
	}
	if (warnings.length) {
		logger.warn('Compilation warnings:', /** @type {any}*/ (warnings))
	}

	// Contract-free files still appear in sources. A missing entry in both maps is an invalid result.
	const artifacts = solcOutput.contracts?.[entryModule.id] ?? (solcOutput.sources?.[entryModule.id] ? {} : undefined)

	if (includeAst) {
		const asts = Object.fromEntries(
			Object.entries(solcOutput.sources ?? {}).map(([id, source]) => {
				return [id, source.ast]
			}),
		)
		return {
			artifacts,
			modules,
			asts,
			solcInput,
			solcOutput: solcOutput,
		}
	}
	return {
		artifacts,
		modules,
		asts: undefined,
		solcInput: solcInput,
		solcOutput: solcOutput,
	}
}
