import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
export const experiment = path.join(repository, 'experiments/PORT-4369')

/** Resolves from the workspace package that already depends on `name`, so the experiment adds no dependencies. */
const requireFrom = (workspace) => createRequire(path.join(repository, 'packages', workspace, 'package.json'))

/** Virtual files live here so that `@tevm/contract` resolves as it does for the bundler plugins. */
export const contractConsumer = path.join(repository, 'packages/unplugin')

export const ts = requireFrom('ts-plugin')('typescript')
export const loadSolc = () => requireFrom('compiler')('solc')
export const contractPackageUrl = pathToFileURL(
	path.join(path.dirname(requireFrom('unplugin').resolve('@tevm/contract')), 'index.js'),
).href

/** Loads today's generator with a plain synchronous signature. */
export const loadReference = async () => {
	const effectDirectory = (requireFrom('runtime').resolve.paths('effect') ?? [])
		.map((directory) => path.join(directory, 'effect'))
		.find((candidate) => existsSync(candidate))
	if (effectDirectory === undefined) throw new Error('Cannot find effect. Run pnpm install first.')
	const [{ generateRuntime }, { runSync }] = await Promise.all([
		import('../../../../packages/runtime/src/index.js'),
		import(pathToFileURL(path.join(effectDirectory, 'dist/esm/Effect.js')).href),
	])
	return (artifacts, moduleType, includeBytecode, contractPackage) =>
		runSync(generateRuntime(artifacts, moduleType, includeBytecode, contractPackage))
}
