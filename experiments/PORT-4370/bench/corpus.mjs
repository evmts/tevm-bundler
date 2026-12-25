/** Command line shared by the parity runs: a directory of Solidity files and its remappings. */
import { globSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

/** @param {string[]} args */
export const readCorpus = (args) => {
	/** @type {Record<string, string>} */
	const remappings = {}
	args.forEach((arg, i) => {
		if (args[i - 1] !== '--remap') return
		const at = arg.indexOf('=')
		remappings[arg.slice(0, at)] = resolve(arg.slice(at + 1)) + (arg.endsWith('/') ? '/' : '')
	})
	if (!args[0] || args[0].startsWith('--'))
		throw new Error('usage: <directory> [--remap prefix=target]... [--relax-pragma] [--verbose]')
	const root = resolve(args[0])
	const files = globSync('**/*.sol', { cwd: root })
		.filter((file) => !file.endsWith('.s.sol'))
		.map((file) => resolve(root, file))
		.filter((file) => statSync(file).isFile())
		.sort()
	/** @type {Map<string, string>} */
	const cache = new Map()
	/**
	 * Lets the one tested compiler accept packages that pin another 0.8 release.
	 * Every engine reads the same relaxed text.
	 * @param {string} path
	 */
	const relaxed = (path) => {
		const known = cache.get(path)
		if (known !== undefined) return known
		const code = readFileSync(path, 'utf8').replace(/^(\s*pragma\s+solidity\s)[^;]*;/gm, (all, head) =>
			/0\.8|>=\s*0\.[4-7]/.test(all) ? `${head}>=0.8.0;` : all,
		)
		cache.set(path, code)
		return code
	}
	return {
		root,
		files,
		remappings,
		verbose: args.includes('--verbose'),
		read: args.includes('--relax-pragma') ? relaxed : undefined,
	}
}

/** ABI entries and documentation of a contract as comparable strings. @param {any} artifact */
export const describe = (artifact) =>
	new Set([...artifact.abi.map((/** @type {any} */ item) => JSON.stringify(item)), JSON.stringify(artifact.userdoc)])

/** @param {any[]} expected @param {any[]} actual */
export const printDifference = (expected, actual) => {
	for (const want of expected) {
		const got = actual.find((candidate) => candidate.contractName === want.contractName)
		const [a, b] = [describe(want), got ? describe(got) : new Set()]
		for (const line of a) if (!b.has(line)) console.log(`  - ${want.contractName} ${line.slice(0, 300)}`)
		for (const line of b) if (!a.has(line)) console.log(`  + ${want.contractName} ${line.slice(0, 300)}`)
	}
}
