/**
 * The experiment is not a workspace package, so it borrows the versions the
 * repository already locks by resolving from the packages that declare them.
 */
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))

/** @param {string} dir directory, relative to the repository root, to resolve from */
export const requireFrom = (dir) => createRequire(`${repoRoot}${dir}/`)

/**
 * Loads the ESM entry of a workspace package.
 * @param {string} name directory name under packages/
 */
export const workspace = (name) => import(pathToFileURL(`${repoRoot}packages/${name}/dist/index.js`).href)

export const solcPath = requireFrom('packages/base-bundler').resolve('solc')
export const requireHoisted = requireFrom('node_modules/.pnpm/node_modules')
