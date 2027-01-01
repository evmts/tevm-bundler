/**
 * Reads the part of a TEVM project configuration that affects import resolution, without loading Effect or a schema
 * library. Settings outside the common case return null, and the caller then uses the original loader and pipeline.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import nodePath from 'node:path'

/** @param {string} file */
const readOptional = (file) => {
	try {
		return readFileSync(file, 'utf8')
	} catch (error) {
		if (/** @type {any} */ (error).code === 'ENOENT') return undefined
		throw error
	}
}

/**
 * @param {string} dir project directory
 * @returns {{ remappings: Record<string, string>, libs: string[] } | null}
 */
export const readConfig = (dir) => {
	if (['tevm.config.json', 'tevm.json', 'jsconfig.json'].some((name) => existsSync(nodePath.join(dir, name))))
		return null
	const text = readOptional(nodePath.join(dir, 'tsconfig.json'))
	if (text === undefined) return { remappings: {}, libs: [] }
	let options
	try {
		options = JSON.parse(text).compilerOptions
	} catch {
		// Comments and trailing commas are legal in a tsconfig. Leave them to the parser that knows them.
		return null
	}
	const plugin = options?.plugins?.find?.((/** @type {any} */ p) => p?.name === '@tevm/ts-plugin')
	// Without the plugin entry the original falls back to its defaults and ignores remappings.txt as well.
	if (plugin === undefined)
		return options === undefined || options.plugins?.length ? null : { remappings: {}, libs: [] }
	if (Object.keys(plugin).length > 1 || options.baseUrl !== undefined || options.paths !== undefined) return null

	/** @type {Record<string, string>} */
	const remappings = {}
	for (const raw of (readOptional(nodePath.join(dir, 'remappings.txt')) ?? '').split(/\r\n|\r|\n/)) {
		const line = raw.trim()
		if (line === '') continue
		const at = line.indexOf('=')
		if (at < 1) return null
		const target = line.slice(at + 1).trim()
		remappings[line.slice(0, at).trim()] = /^(?:[A-Za-z]:)?[/\\]/.test(target) ? target : `${dir}/${target}`
	}
	return { remappings, libs: [] }
}

/** The package that generated modules import from, or null if neither is installed. @param {string} dir @returns {'tevm/contract' | '@tevm/contract' | null} */
export const findContractPackage = (dir) => {
	const { resolve } = createRequire(`${dir}/`)
	for (const name of /** @type {const} */ (['tevm/contract', '@tevm/contract'])) {
		try {
			resolve(name)
			return name
		} catch {}
	}
	return null
}
