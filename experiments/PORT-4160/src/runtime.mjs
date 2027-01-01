// Binds the experiment to the repository's own source, unbuilt and unmodified, so that every
// arm uses the production loader, import scanner and import resolver.
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const packageUrl = (name, file = 'src/index.js') => pathToFileURL(path.join(repoRoot, 'packages', name, file)).href

// Resolve third-party modules from the packages that already declare them.
const owners = {
	'jsonc-parser': 'effect',
	'effect/Effect': 'config',
	'effect/Logger': 'config',
	effect: 'config',
	solc: 'base-bundler',
}
const workspace = /^@tevm\/(config|effect|resolutions|solc|compiler|runtime|bundler-cache|base-bundler)$/

registerHooks({
	resolve(specifier, context, next) {
		const local = workspace.exec(specifier)
		// The compiler package's index also loads an unrelated TypeScript entry point.
		if (local?.[1] === 'compiler')
			return { url: new URL('./compiler-entry.mjs', import.meta.url).href, shortCircuit: true }
		if (local) return { url: packageUrl(local[1]), shortCircuit: true }
		const owner = owners[specifier]
		if (owner && context.parentURL?.includes('/experiments/PORT-4160/')) {
			return next(specifier, { ...context, parentURL: packageUrl(owner) })
		}
		return next(specifier, context)
	},
})

export const { loadConfig, defaultConfig } = await import('@tevm/config')
export const { runSync, provide, either } = await import('effect/Effect')
const Logger = await import('effect/Logger')
export const jsonc = await import('jsonc-parser')
export const { resolveImportPath } = await import(packageUrl('resolutions', 'src/utils/resolveImportPath.js'))
export const { scanSolidityImports } = await import(packageUrl('resolutions', 'src/utils/scanSolidityImports.js'))

/** Runs the production loader and captures what it prints, exactly as a user would see it. */
export const productionLoad = (dir) => {
	const printed = []
	const sink = Logger.replace(
		Logger.defaultLogger,
		Logger.make((entry) => printed.push(Logger.logfmtLogger.log(entry))),
	)
	const result = runSync(provide(either(loadConfig(dir)), sink))
	return result._tag === 'Right' ? { config: result.right, printed } : { error: result.left, printed }
}
