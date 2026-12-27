#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { bundler, type FileAccessObject } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { loadConfig } from '@tevm/config'
import { runSync } from 'effect/Effect'
import { glob } from 'glob'
import solc from 'solc'

const fao: FileAccessObject = {
	existsSync: existsSync,
	readFile: readFile,
	readFileSync: readFileSync,
	writeFileSync: writeFileSync,
	statSync,
	stat,
	mkdirSync,
	mkdir,
	writeFile,
	exists: async (path: string) => {
		try {
			await access(path)
			return true
		} catch (_e) {
			return false
		}
	},
}

/**
 * Displays the help information for the tevm-gen CLI tool.
 * Shows usage instructions and available command line options.
 */
const showHelp = () => {
	console.log(`
Usage: tevm-gen [cwd] [include]
Description:
  Writes .sol.ts runtime bindings alongside Solidity contracts.
  Generated files import @tevm/contract. Existing bindings are overwritten.

Arguments:
  cwd             Working directory (defaults to current directory)
  include         Glob pattern(s) for Solidity files, comma-separated (defaults to 'src/**/*.sol')

Options:
  -h, --help      Show this help message and exit
`)
}

/**
 * Generates TypeScript runtime bindings for Solidity contracts.
 *
 * This function:
 * 1. Finds all Solidity files matching the include patterns
 * 2. Loads the Tevm configuration from the working directory
 * 3. Creates a bundler cache to speed up compilation
 * 4. For each Solidity file, generates TypeScript runtime bindings
 * 5. Writes the generated TypeScript files alongside the Solidity files
 *
 * @param {string} cwd - The working directory to use as the base for file resolution
 * @param {string[]} include - Array of glob patterns to match Solidity files
 * @throws {Error} If no matching files are found
 */
const generate = async (cwd = process.cwd(), include = ['src/**/*.sol']) => {
	console.log('Generating bindings from contracts...', { dir: cwd, include })
	const files = glob.sync(include, {
		cwd,
		absolute: true,
	})
	if (files.length === 0) {
		throw new Error('No files found')
	}
	const config = runSync(loadConfig(cwd))
	const solcCache = createCache(config.cacheDir, fao, cwd)
	const plugin = bundler(config, console, fao, solc, solcCache, '@tevm/contract')
	await Promise.all(
		files.map(async (file) => {
			const tsContent = await plugin.resolveTsModule(file, cwd, false, true)
			await writeFile(`${file}.ts`, tsContent.code)
		}),
	)
}

// A top-level comma separates globs. Commas inside braces and
// character classes belong to the glob itself.
const splitPatterns = (patterns: string) => {
	const result: string[] = []
	let start = 0
	let braces = 0
	let inClass = false
	for (let i = 0; i < patterns.length; i++) {
		const char = patterns[i]
		if (char === '\\') i++
		else if (char === ']') inClass = false
		else if (char === '[') inClass = true
		else if (inClass) continue
		else if (char === '{') braces++
		else if (char === '}' && braces) braces--
		else if (char === ',' && !braces) {
			result.push(patterns.slice(start, i))
			start = i + 1
		}
	}
	return [...result, patterns.slice(start)]
}

const args = process.argv.slice(2)

if (args.includes('-h') || args.includes('--help')) {
	showHelp()
	process.exit(0)
}

const [userCwd, userInclude] = args
const cwd = userCwd || process.cwd()
const include = userInclude ? splitPatterns(userInclude) : ['src/**/*.sol']

generate(cwd, include).catch((e) => {
	console.error(e)
	process.exit(1)
})
