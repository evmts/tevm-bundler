import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const packages = fileURLToPath(new URL('../../../packages/', import.meta.url))

// The experiment is outside the pnpm workspace, so each dependency is resolved
// from the maintained package that already declares it.
const owners = {
	solc: 'unplugin',
	'solc/package.json': 'unplugin',
	'@tevm/config': 'unplugin',
	'@tevm/resolutions': 'compiler',
	'@tevm/runtime': 'base-bundler',
	'effect/Effect': 'base-bundler',
}

/** @param {keyof typeof owners} name */
export const load = (name) => createRequire(`${packages}${owners[name]}/package.json`)(name)

export const packagesDirectory = packages
