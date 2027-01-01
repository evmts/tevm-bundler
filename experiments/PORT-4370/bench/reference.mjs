/** The repository's own pipeline, driven the way the bundler and TypeScript plugins drive it. */
import './repo-hooks.mjs'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { depsDir } from './repo-hooks.mjs'

// @ts-expect-error repo-hooks.mjs resolves it
const { resolveArtifactsSync } = await import('@tevm/compiler')
// @ts-expect-error repo-hooks.mjs resolves it
const { generateRuntime } = await import('@tevm/runtime')
const { runSync } = await import('effect/Effect')

/** Loads soljson, which takes most of a cold start. */
export const loadSolc = () => createRequire(join(depsDir, 'noop.js'))('solc')

const silent = { info() {}, warn() {}, log() {}, error() {} }

/**
 * @param {any} solc
 * @param {string} file
 * @param {{ remappings?: Record<string, string>, libs?: string[], read?: (path: string) => string }} [options]
 */
export const compile = (solc, file, { remappings = {}, libs = [], read } = {}) => {
	const fao = { existsSync, readFileSync: read ?? ((/** @type {string} */ path) => readFileSync(path, 'utf8')) }
	const { log } = console
	// The sync compiler prints diagnostics with console.log.
	console.log = () => {}
	try {
		return resolveArtifactsSync(file, dirname(file), silent, { remappings, libs }, false, false, fao, solc)
	} finally {
		console.log = log
	}
}

/** @param {any} artifacts @param {string} format @param {string} [contractPackage] @returns {string} */
export const emit = (artifacts, format, contractPackage = 'tevm/contract') =>
	runSync(generateRuntime(artifacts, format, false, contractPackage))
