/**
 * Property/fuzz tests for `@tevm/unplugin` virtual module ID filtering,
 * sidecar precedence, and `@tevm/contract` resolution confinement.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tevmUnplugin } from './tevmUnplugin.js'

const SEED = Number(process.env['FUZZ_SEED'] ?? 0x0b04d101) >>> 0
const RUNS = Math.max(1, Number(process.env['FUZZ_RUNS'] ?? 500))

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
		int,
		bool: (p = 0.5) => next() < p,
		pick: <T>(arr: readonly T[]): T => arr[int(0, arr.length - 1)] as T,
	}
}

const RUNTIME_SIDECARS = ['.ts', '.js', '.mjs', '.cjs'] as const
const NON_SOL_EXTENSIONS = ['', '.ts', '.js', '.mjs', '.sol.ts', '.sol.d.ts', '.json', '.txt', '.sol?raw'] as const

describe('tevmUnplugin virtual module ID confinement fuzz', () => {
	const tempDirs: string[] = []
	afterEach(() => {
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
	})

	it(`loadInclude only accepts .sol modules without runtime sidecars (${RUNS} runs)`, () => {
		const rng = makeRng(SEED)
		const workspace = mkdtempSync(join(tmpdir(), 'tevm-unplugin-fuzz-'))
		tempDirs.push(workspace)
		const plugin = tevmUnplugin({}, { framework: 'rollup' } as any)

		for (let run = 0; run < RUNS; run++) {
			const isSol = rng.bool(0.5)
			const baseName = `Contract_${run}`
			if (!isSol) {
				const ext = rng.pick(NON_SOL_EXTENSIONS)
				const id = join(workspace, `${baseName}${ext}`)
				expect(plugin.loadInclude?.(id)).toBe(false)
				continue
			}

			const solPath = join(workspace, `${baseName}.sol`)
			writeFileSync(solPath, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract C {}\n')
			const hasDts = rng.bool(0.4)
			const hasRuntimeSidecar = rng.bool(0.4)
			if (hasDts) writeFileSync(`${solPath}.d.ts`, 'export {}\n')
			if (hasRuntimeSidecar) {
				const ext = rng.pick(RUNTIME_SIDECARS)
				writeFileSync(`${solPath}${ext}`, 'export const C = {}\n')
			}

			// .sol.d.ts MUST NEVER suppress compilation; executable sidecars MUST suppress it
			expect(plugin.loadInclude?.(solPath)).toBe(!hasRuntimeSidecar)
		}
	})

	it('resolveId returns null for arbitrary non-@tevm/contract and adversarial virtual IDs', async () => {
		const rng = makeRng(SEED ^ 0x12345678)
		const plugin = tevmUnplugin({}, { framework: 'rollup' } as any)
		const prefixes = ['', '\0virtual:', 'virtual:', '../', '../../', '/etc/', 'node:', '@other/', 'tevm/']

		for (let run = 0; run < RUNS; run++) {
			const id = `${rng.pick(prefixes)}mod_${run}${rng.pick(['', '.sol', '.js', '.ts'])}`
			const importer = rng.pick([
				undefined,
				'/outside/file.ts',
				`${process.cwd()}/src/app.ts`,
				'/x/node_modules/pkg/a.js',
			])
			const resolved = await (plugin.resolveId as (id: string, importer?: string) => Promise<string | null>)(
				id,
				importer,
			)
			expect(resolved).toBeNull()
		}
	})
})
