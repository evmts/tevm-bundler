/**
 * Differential fuzzing. Random projects are edited step by step, and after every step four answers must be
 * identical: the native engine refreshed in place, the native engine from scratch, and both again in JavaScript.
 */
import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { openGraph } from '../src/index.mjs'
import { discard, rng, tempDir } from './project.mjs'

const RUNS = Number(process.env['FUZZ_RUNS'] ?? 60)
const STEPS = Number(process.env['FUZZ_STEPS'] ?? 25)
const SEED = Number(process.env['FUZZ_SEED'] ?? 4363)

// biome-ignore format: a table
const DIRS = ['contracts', 'contracts/a', 'contracts/a/b', 'lib', 'lib/kit', 'lib/kit/deep', 'node_modules/kit', 'node_modules/@s/kit', 'contracts/node_modules/kit', 'vendor', 'vendor/node_modules/kit']
const NAMES = ['A.sol', 'B.sol', 'C.sol', 'D.sol', 'é ü.sol']
// biome-ignore format: a table
const TOKENS = ['/* import "./A.sol"; */', '// import "./A.sol";\n', "string constant S = 'import \"./A.sol\"';\n", 'contract X { function f() external { assembly { let import := 1 } } }\n', '"', "'", '/*', '*/', '{', '}', '\\', 'import', 'import {A as Z, B} from', 'import * as Q from', ';', '\r\n', '\r', '\t', 'é', '\u2028', 'unicode"☃"', 'hex"00"', '$import "./B.sol";']

/** @param {(n: number) => number} random */
const pick = (random) =>
	/** @type {<T>(items: readonly T[]) => T} */ ((items) => /** @type {any} */ (items[random(items.length)]))

/** @param {(n: number) => number} random */
const specifier = (random) => {
	const one = pick(random)
	const name = one(NAMES)
	// biome-ignore format: a table
	const plain = one([`./${name}`, `../${name}`, `./a/${name}`, `kit/${name}`, `@s/kit/${name}`, `kit/deep/${name}`, `kit/deep/../${name}`, `kit/../${name}`, `kit/deep/../../${name}`, `k/${name}`, `kk${name}`, `.//${name}`, `./x/../${name}`, `../../../../../../../../../../${name}`, `.hidden/${name}`, `deep/${name}`, `./link/${name}`, `kit/link/${name}`, 'kit', '.', '..', '', `kit\\${name}`, `kit/deep\\..\\..\\${name}`, 'a\0b'])
	if (random(6)) return plain.replaceAll('\0', '\\x00')
	// Spell some characters as escapes, including ones that solc rejects.
	return Array.from(plain.replaceAll('\\', '/'), (c) => {
		const code = c.charCodeAt(0)
		return random(4)
			? c
			: one([
					`\\x${code.toString(16).padStart(2, '0')}`,
					`\\u${code.toString(16).padStart(4, '0')}`,
					`\\\n${c}`,
					`\\\r\n${c}`,
					'\\q',
					'\\x4',
					c,
				])
	}).join('')
}

/**
 * Half of the projects import only files that exist, so that intact closures, shared files, and cycles are
 * common. The other half import anything.
 * @param {(n: number) => number} random @param {boolean} healthy @param {string} dir
 */
const source = (random, healthy, dir) => {
	const one = pick(random)
	let text = 'pragma solidity ^0.8.20;\n'
	for (let k = random(5); k > 0; k--) {
		const quote = one(['"', '"', "'"])
		const to = path.relative(dir, `${one(DIRS.slice(0, 5))}/${one(NAMES)}`)
		const literal = `${quote}${healthy && random(40) ? one([`./${to}`, to.startsWith('.') ? to : `./${to}`]) : specifier(random)}${quote}`
		text += one([
			`import ${literal};\n`,
			`import{A}from${literal};`,
			`import * as N /* ' */ from ${literal};\n`,
			`import {A as B, C} // "x"\n from ${literal};\n`,
			`import ${literal} as Z;\n`,
		])
		if (!random(8)) text += one(TOKENS)
	}
	return `${text}contract K${random(3)} {}\n`
}

/** @param {string} root @param {(n: number) => number} random @param {boolean} healthy */
const mutate = (root, random, healthy) => {
	const one = pick(random)
	const dir = one(DIRS)
	const file = path.join(root, dir, one(NAMES))
	const stat = lstatSync(file, { throwIfNoEntry: false })
	switch (healthy ? 2 + random(10) : random(10)) {
		case 0:
			discard(file)
			return 'delete'
		case 1: {
			const to = path.join(root, one(DIRS), one(NAMES))
			if (!stat || stat.isDirectory() || lstatSync(to, { throwIfNoEntry: false })?.isDirectory()) return 'nothing'
			mkdirSync(path.dirname(to), { recursive: true })
			renameSync(file, to)
			return 'rename'
		}
		case 2: {
			// Same size, and the old mtime put back: only ctime can reveal it.
			if (!stat?.isFile()) return 'nothing'
			const text = readFileSync(file, 'utf8')
			writeFileSync(file, text.replace(/K\d/, `K${random(10)}`))
			utimesSync(file, stat.atime, stat.mtime)
			return 'stealth edit'
		}
		case 3:
			if (stat?.isFile()) utimesSync(file, 1, random(1e9))
			return 'touch'
		case 4: {
			const link = path.join(root, one(['contracts', 'lib/kit', 'node_modules/kit']), 'link')
			if (!lstatSync(path.dirname(link), { throwIfNoEntry: false })) return 'nothing'
			discard(link)
			symlinkSync(one(['../vendor', '../lib/kit', 'deep', '../../outside', 'missing', 'link', root]), link)
			return 'relink'
		}
		case 5: {
			const at = path.join(
				root,
				one(['node_modules/kit', 'contracts/node_modules', 'lib/kit/deep', 'vendor/node_modules']),
			)
			if (random(2)) discard(at)
			else mkdirSync(at, { recursive: true })
			return 'package'
		}
		default:
			if (stat && !stat.isFile()) discard(file)
			mkdirSync(path.dirname(file), { recursive: true })
			writeFileSync(file, source(random, healthy, dir))
			return 'write'
	}
}

/** @param {import('../src/snapshot.mjs').Snapshot} snapshot */
const describe = (snapshot) => {
	const { stats, data, entries } = snapshot
	const files = Array.from({ length: stats.files }, (_, i) => data.path(i)).sort()
	return {
		entries,
		files: files.map((f) => [f, snapshot.content(f), snapshot.digest(f), snapshot.imports(f)]),
		problems: snapshot.problems.map(({ message, at, errno, target }) => [message, at, errno, target]),
	}
}

for (const semantics of /** @type {const} */ (['resolutions', 'resolutions-rs'])) {
	test(`${semantics}: ${RUNS} random projects, ${STEPS} edits each`, () => {
		let complete = 0
		let broken = 0
		for (let run = 0; run < RUNS; run++) {
			const random = rng(SEED + run * 7919)
			const healthy = run % 2 === 0
			const root = tempDir('solgraph-fuzz-')
			for (const dir of DIRS)
				for (const name of NAMES)
					if (healthy || random(3)) {
						mkdirSync(path.join(root, dir), { recursive: true })
						writeFileSync(path.join(root, dir, name), source(random, healthy, dir))
					}
			const options = {
				root,
				semantics,
				entries: ['contracts', 'lib/kit/A.sol'],
				libs: random(2) ? ['lib', 'vendor'] : [],
				// biome-ignore format: a table
				remappings: /** @type {[string, string][]} */ ([['k/', 'lib/kit/'], ['kit/deep/', 'lib/kit/deep'], ['kit/deep/', 'vendor/'], ['kk', 'lib/kit/'], ['kit/', random(2) ? 'node_modules/kit' : 'lib/kit/'], ['./a/', 'vendor/']].filter(() => random(2))),
			}
			const live = { native: openGraph({ ...options, engine: 'native' }), js: openGraph({ ...options, engine: 'js' }) }
			for (let step = 0, action = 'create'; step < STEPS; step++, action = mutate(root, random, healthy)) {
				const label = `run ${run} step ${step} after ${action} in ${root}`
				// Partial refreshes in between must not make a later full one skip work.
				if (random(3) === 0)
					for (const graph of Object.values(live)) graph.refresh([path.join(root, 'contracts/A.sol')])
				const before = [live.native.update(), live.js.update()]
				const expected = describe(openGraph({ ...options, engine: 'js' }).refresh())
				assert.deepEqual(
					describe(openGraph({ ...options, engine: 'native', threads: 1 + random(4) }).refresh()),
					expected,
					label,
				)
				for (const update of before)
					assert.deepEqual(describe(update.snapshot), expected, `${update.engine} incremental, ${label}`)
				assert.deepEqual(before[0]?.affected, before[1]?.affected, label)
				for (const [, , digest] of expected.files) digest ? complete++ : broken++
			}
		}
		// The comparison is worthless if every closure is broken, or if none is.
		assert.ok(complete > RUNS * STEPS && broken > RUNS * STEPS, `complete ${complete}, broken ${broken}`)
	})
}
