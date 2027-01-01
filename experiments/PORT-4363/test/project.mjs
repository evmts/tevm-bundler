/** Builders for throwaway Solidity projects, shared by the tests, the demo, and the benchmarks. */
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const PRAGMA = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\n'

/** mulberry32 @param {number} seed @returns {(n: number) => number} Uniform integers in [0, n) */
export const rng = (seed) => {
	let state = seed >>> 0
	return (n) => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = Math.imul(state ^ (state >>> 15), state | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) % n
	}
}

/** @param {string} [name] */
export const tempDir = (name = 'solgraph-') =>
	realpathSync(mkdtempSync(path.join(process.env['SOLGRAPH_TMP'] ?? tmpdir(), name)))

/**
 * A large project that tests only read. It is written once and then reused, so that repeated runs do not
 * fill the disk. @param {string} name @param {(root: string) => string} make
 */
export const fixture = (name, make) => {
	const root = path.join(realpathSync(process.env['SOLGRAPH_TMP'] ?? tmpdir()), `solgraph-fixture-${name}`)
	const marker = `${root}.complete`
	if (!lstatSync(marker, { throwIfNoEntry: false })) {
		mkdirSync(root, { recursive: true })
		make(root)
		writeFileSync(marker, '')
	}
	return root
}

let discarded = 0
/** Makes a path vanish by moving it out of its project. Nothing is deleted. @param {string} file */
export const discard = (file) => {
	if (!lstatSync(file, { throwIfNoEntry: false })) return
	const trash = path.join(process.env['SOLGRAPH_TMP'] ?? tmpdir(), `solgraph-trash-${process.pid}`)
	mkdirSync(trash, { recursive: true })
	renameSync(file, path.join(trash, String(discarded++)))
}

/**
 * Writes files below `root`. A value of `{ link }` makes a symbolic link.
 * @param {string} root
 * @param {Record<string, string | Buffer | { link: string }>} files
 */
export const write = (root, files) => {
	for (const [name, content] of Object.entries(files)) {
		const file = path.join(root, name)
		mkdirSync(path.dirname(file), { recursive: true })
		if (typeof content === 'string' || Buffer.isBuffer(content)) writeFileSync(file, content)
		else symlinkSync(content.link, file)
	}
	return root
}

/**
 * A layered project of `count` files with the shape of a real one: small modules, a few very popular
 * libraries, about three imports per file, and one entry in ten. Bodies average 6 kB.
 * @param {string} root
 * @param {number} count
 */
export const synthesize = (root, count, seed = 1) => {
	const random = rng(seed)
	const name = (/** @type {number} */ i) => `${i % 10 === 0 ? 'contracts' : 'lib'}/m${Math.floor(i / 50)}/C${i}.sol`
	const line =
		'\t/// @dev Reverts if `amount` exceeds the balance. {see} "quoted"\n\tfunction f_N_(uint256 amount) internal pure returns (uint256) { return amount * _N_; }\n'
	/** @type {Record<string, string>} */
	const files = {}
	for (let i = 0; i < count; i++) {
		const targets = new Set()
		// Import only later files, mostly nearby ones, so that closures stay realistic and the graph is acyclic.
		for (let k = random(6); k > 0 && i + 1 < count; k--) {
			targets.add(
				random(4) === 0 ? count - 1 - random(Math.min(20, count - 1 - i)) : Math.min(count - 1, i + 1 + random(40)),
			)
		}
		const imports = Array.from(targets, (t) => {
			const to = path.posix.relative(path.posix.dirname(name(i)), name(t))
			return `import {C${t}} from "${to.startsWith('.') ? to : `./${to}`}";\n`
		})
		const body = Array.from({ length: 10 + random(60) }, (_, n) => line.replaceAll('_N_', String(n)))
		files[name(i)] = `${PRAGMA}${imports.join('')}abstract contract C${i} {\n${body.join('')}}\n`
	}
	return write(root, files)
}
