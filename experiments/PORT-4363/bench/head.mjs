/**
 * Loads the packages that the experiment is compared with. By default they come from this workspace after
 * `pnpm install && pnpm build`. TEVM_PACKAGES points at another copy of `packages/`, RESOLUTIONS_RS at a
 * directory with the crate's index.js and a built .node file.
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const packages = path.resolve(process.env['TEVM_PACKAGES'] ?? path.join(import.meta.dirname, '../../../packages'))
const from = (/** @type {string} */ name) => createRequire(path.join(packages, name, 'package.json'))
const source = (/** @type {string} */ file) => import(pathToFileURL(path.join(packages, file)).href)

/** @param {number[]} values */
export const median = (values) => {
	const v = [...values].sort((a, b) => a - b)
	return (Number(v[(v.length - 1) >> 1]) + Number(v[v.length >> 1])) / 2
}

export const available = existsSync(path.join(packages, 'resolutions/src/moduleFactory.js'))

/** Runs an effect with the same `effect` instance that @tevm/resolutions uses. */
const loadEffect = async () => {
	const manifest = from('resolutions').resolve('effect/package.json')
	return import(pathToFileURL(path.join(path.dirname(manifest), 'dist/esm/Effect.js')).href)
}

/** Only the import resolver, so that its start-up time does not include the bundler and the compiler. */
export const loadResolver = async () => {
	const [{ moduleFactory }, { runSync }] = await Promise.all([source('resolutions/src/index.js'), loadEffect()])
	return { moduleFactory, runSync }
}

export const loadHead = async () => {
	const [resolver, { bundler }, { createCache }, { defaultConfig }] = await Promise.all([
		loadResolver(),
		source('base-bundler/src/index.js'),
		source('bundler-cache/src/index.js'),
		source('config/src/index.js'),
	])
	return { ...resolver, bundler, createCache, defaultConfig, solc: from('base-bundler')('solc') }
}

/** The crate's own loader and binary, or the reason why it does not load. */
export const loadCrate = () => {
	const dir = path.resolve(process.env['RESOLUTIONS_RS'] ?? path.join(packages, 'resolutions-rs'))
	try {
		return { crate: createRequire(import.meta.url)(path.join(dir, 'index.js')), error: undefined }
	} catch (error) {
		return { crate: undefined, error }
	}
}
