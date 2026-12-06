/**
 * Adversarial property/fuzz tests for cache & virtual module ID path confinement
 * (`getArtifactsPath` and `getMetadataPath`).
 *
 * Verifies across 1,000+ randomized traversal payloads, external absolute paths,
 * Windows drive prefixes, dot-segments, and relative/absolute cacheDir settings
 * that NO crafted module ID can ever escape `cacheRoot`.
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cacheHash } from './cacheHash.js'
import { getArtifactsPath } from './getArtifactsPath.js'
import { getMetadataPath } from './getMetadataPath.js'

const SEED = Number(process.env['FUZZ_SEED'] ?? 0xca04e001) >>> 0
const RUNS = Math.max(1, Number(process.env['FUZZ_RUNS'] ?? 1000))

function makeRng(seed: number) {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
	const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
	return {
		next,
		int,
		bool: (p = 0.5) => next() < p,
		pick: <T>(arr: readonly T[]): T => arr[int(0, arr.length - 1)] as T,
	}
}

const ADVERSARIAL_SEGMENTS = [
	'..',
	'...',
	'.',
	'src',
	'contracts',
	'lib',
	'etc',
	'passwd',
	'__external__',
	'__projects__',
	'with space',
	'$&',
	'$$',
	'ünï',
	'日本',
	'@scope',
	'virtual:tevm',
	'C:',
	'D:',
]

const ITEMS = ['dts', 'artifactsJson', 'mjs'] as const

function expectedCacheRoot(cwd: string, cacheDir: string): string {
	const resolvedCwd = path.resolve(cwd)
	return path.isAbsolute(cacheDir)
		? path.join(path.resolve(cacheDir), '__projects__', cacheHash(resolvedCwd).slice(0, 16))
		: path.resolve(cwd, cacheDir)
}

function isConfinedInside(root: string, candidate: string): boolean {
	const rel = path.relative(root, candidate)
	return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

describe('bundler-cache virtual module ID confinement fuzz', () => {
	it(`strictly confines all resolved artifact and metadata paths inside cacheRoot (${RUNS} runs)`, () => {
		const rng = makeRng(SEED)
		const cwds = ['/workspace/project', '/workspace/project/nested/app', '/tmp/tevm app']
		const cacheDirs = ['.tevm', '.cache/tevm', '/tmp/shared-tevm-cache']

		for (let run = 0; run < RUNS; run++) {
			const cwd = rng.pick(cwds)
			const cacheDir = rng.pick(cacheDirs)
			const cacheRoot = expectedCacheRoot(cwd, cacheDir)

			const depth = rng.int(1, 8)
			const segments = Array.from({ length: depth }, () => rng.pick(ADVERSARIAL_SEGMENTS))
			const prefix = rng.pick(['', '/', './', '../', '../../../', 'C:\\', 'virtual:'])
			const moduleId = `${prefix}${segments.join('/')}/Contract${run}.sol`
			const item = rng.pick(ITEMS)

			const art = getArtifactsPath(moduleId, item, cwd, cacheDir)
			const meta = getMetadataPath(moduleId, cwd, cacheDir)

			// Strict containment: neither dir nor file path may ever escape cacheRoot
			expect(isConfinedInside(cacheRoot, art.dir)).toBe(true)
			expect(isConfinedInside(cacheRoot, art.path)).toBe(true)
			expect(isConfinedInside(cacheRoot, meta.dir)).toBe(true)
			expect(isConfinedInside(cacheRoot, meta.path)).toBe(true)

			// Artifact and metadata paths always share the exact same directory
			expect(art.dir).toBe(meta.dir)
			expect(path.dirname(art.path)).toBe(art.dir)
			expect(path.dirname(meta.path)).toBe(meta.dir)
			expect(path.basename(meta.path)).toBe('metadata.json')

			// Any entry that resolves outside cwd MUST be quarantined under __external__/
			const resolvedEntry = path.resolve(cwd, moduleId)
			const relToCwd = path.relative(path.resolve(cwd), resolvedEntry)
			const outsideCwd = relToCwd === '..' || relToCwd.startsWith(`..${path.sep}`) || path.isAbsolute(relToCwd)
			if (outsideCwd) {
				expect(path.relative(cacheRoot, art.dir).startsWith(`__external__${path.sep}`)).toBe(true)
			}
		}
	})

	it('is deterministic and isolates different project cwds sharing an absolute cacheDir', () => {
		const rng = makeRng(SEED ^ 0x55aa55aa)
		for (let run = 0; run < 200; run++) {
			const dir = rng.pick(['contracts', 'src', 'lib/nested'])
			const id = `${dir}/Token${run}.sol`
			const item = rng.pick(ITEMS)
			const a1 = getArtifactsPath(id, item, '/workspace/app-a', '/tmp/global-tevm-cache')
			const a2 = getArtifactsPath(id, item, '/workspace/app-a', '/tmp/global-tevm-cache')
			const b = getArtifactsPath(id, item, '/workspace/app-b', '/tmp/global-tevm-cache')
			expect(a1).toEqual(a2)
			expect(a1.path).not.toBe(b.path)
		}
	})
})
