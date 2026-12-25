/**
 * Turns a `.sol` file into the module text that `@tevm/runtime` would generate for it, without a Solidity compiler.
 *
 * The native engine parses and types declarations. This file reads sources, resolves import paths and hands both over.
 * Anything the engine cannot decide exactly raises `TEVM_DECLINED`; `withFallback` then uses the original pipeline.
 */
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const isFile = (file) => statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
const posix = (file) => file.replace(/\\/g, '/')

/** Import resolution with the rules of `@tevm/resolutions`: longest remapping first, then relative, then node_modules and libs. */
export const resolveSpecifier = (from, specifier, remappings = {}, libs = []) => {
	const prefix = Object.keys(remappings)
		.filter((key) => specifier.startsWith(key))
		.sort((a, b) => b.length - a.length)[0]
	if (prefix !== undefined) {
		const value = remappings[prefix]
		const rest = specifier.slice(prefix.length)
		const root = path.resolve(posix(value))
		const target = path.resolve(posix(value + rest))
		const directory = /[\\/]$/.test(value) || /^[\\/]/.test(rest)
		const inside =
			target === root ||
			target.startsWith(root.endsWith('/') ? root : `${root}/`) ||
			(!directory && target.startsWith(root))
		if (!inside) throw new Error(`Import ${specifier} escapes remapping target ${value} for prefix ${prefix}`)
		return target
	}
	if (specifier.startsWith('.')) return path.resolve(path.dirname(from), posix(specifier))
	if (path.isAbsolute(specifier)) return specifier
	for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
		if (path.basename(dir) !== 'node_modules') {
			const file = path.join(dir, 'node_modules', specifier)
			if (isFile(file)) return file
		}
		if (dir === path.dirname(dir)) break
	}
	for (const lib of libs) {
		const file = path.resolve(lib, specifier)
		if (isFile(file)) return file
	}
	throw new Error(`Could not resolve import ${specifier} from ${from}`)
}

/**
 * @param {object} [options]
 * @param {Record<string, string>} [options.remappings]
 * @param {string[]} [options.libs]
 * @param {(signature: string) => number} [options.selector] First four bytes of keccak256, from an established library.
 *   Only used to order overloads the way solc does. Contracts with overloads are declined without it. It must not call back
 *   into the importer.
 * @param {(file: string) => string} [options.readFile]
 * @param {string} [options.engine] Path of the native engine
 */
export const createImporter = ({
	remappings = {},
	libs = [],
	selector,
	readFile = (file) => readFileSync(file, 'utf8'),
	engine = process.env.TEVM_ENGINE ?? path.join(here, '..', 'engine.linux-x64.node'),
} = {}) => {
	const native = require(engine).create()
	/** @type {Map<string, { text: string, imports: string[] }>} */
	const sources = new Map()
	/** Parsed files whose imports are not bound yet. It outlives a failed load, so a retry finishes the work. */
	const unlinked = new Set()

	/** Parses `file` and everything it imports. Files whose text did not change are not parsed again. */
	const load = (entry, overlay) => {
		const queue = [entry]
		const seen = new Set(queue)
		for (const file of queue) {
			const text = overlay?.get(file) ?? readFile(file)
			let source = sources.get(file)
			if (source?.text !== text) {
				sources.delete(file)
				const imports = native
					.setSource(file, text)
					.map((specifier) => resolveSpecifier(file, specifier, remappings, libs))
				source = { text, imports }
				sources.set(file, source)
				unlinked.add(file)
			}
			for (const target of source.imports)
				if (!seen.has(target)) {
					seen.add(target)
					queue.push(target)
				}
		}
		for (const file of seen)
			if (unlinked.has(file)) {
				native.link(file, sources.get(file).imports)
				unlinked.delete(file)
			}
		return seen
	}

	/** @returns {{ code: string, files: string[] }} */
	const generate = (file, format = 'mjs', contractPackage = '@tevm/contract', overlay) => {
		const entry = path.resolve(file)
		const files = load(entry, overlay)
		return { code: native.generate(entry, format, contractPackage, selector), files: [...files] }
	}
	return { generate, memory: native.memory }
}

const METHODS = { resolveEsmModule: 'mjs', resolveCjsModule: 'cjs', resolveTsModule: 'ts', resolveDts: 'dts' }

/**
 * An object with the methods of `bundler()` from `@tevm/base-bundler`. The engine answers first. Requests for bytecode or
 * an AST, and files the engine declines, go to the original bundler, which is only created when that happens.
 *
 * @param {ReturnType<typeof createImporter>} importer
 * @param {() => object} createBundler
 */
export const withFallback = (importer, createBundler, contractPackage) => {
	let original
	const viaSolc = (method, args) => {
		if (!original) original = createBundler()
		return original[method](...args)
	}
	const viaEngine = (format, [modulePath, basedir, includeAst, includeBytecode]) => {
		if (includeAst || includeBytecode) return undefined
		try {
			const file = modulePath.startsWith('.') ? path.resolve(basedir, modulePath) : modulePath
			const { code, files } = importer.generate(file, format, contractPackage)
			return { code, modules: Object.fromEntries(files.map((id) => [id, { id }])) }
		} catch (error) {
			if (error.code === 'TEVM_DECLINED') return undefined
			throw error
		}
	}
	return Object.fromEntries(
		Object.entries(METHODS).flatMap(([method, format]) => [
			[`${method}Sync`, (...args) => viaEngine(format, args) ?? viaSolc(`${method}Sync`, args)],
			[method, async (...args) => viaEngine(format, args) ?? viaSolc(method, args)],
		]),
	)
}
