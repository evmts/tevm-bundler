import { resolve } from 'node:path'
import type { ResolvedArtifacts } from '@tevm/compiler'
import { defaultConfig } from '@tevm/config'
import { runSync } from 'effect/Effect'
import solc from 'solc'
import { expect, it } from 'vitest'
import { createCompileFingerprint } from './createCompileFingerprint.js'
import { hasCurrentImports } from './hasCurrentImports.js'
import { readCache } from './readCache.js'
import { readCacheSync } from './readCacheSync.js'
import { logger, probe, snapshot } from './testing-utils.probe.js'
import { writeCache } from './writeCache.js'
import { writeCacheSync } from './writeCacheSync.js'

const flags = [false, true]
const path = resolve('Items.sol').replaceAll('\\', '/')
const asts: NonNullable<ResolvedArtifacts['asts']> = {
	[path]: { id: 1, nodeType: 'SourceUnit', absolutePath: path, src: '0:0:0', exportedSymbols: {}, nodes: [] },
}
const outputs = [
	{ value: undefined, available: false },
	{ value: '', available: false },
	{ value: '1234', available: true },
	{ value: { sourceMap: '0:1:0' }, available: false },
	{ value: { object: '' }, available: true },
	{ value: { object: '1234' }, available: true },
]
it('both readers satisfy the complete creation and deployed output availability table', async () => {
	for (const creation of outputs)
		for (const deployed of outputs)
			for (const requireBytecode of flags) {
				const value = snapshot({ bytecode: creation.value, deployedBytecode: deployed.value })
				const cache = probe(value)
				const expected = !requireBytecode || creation.available || deployed.available ? value : undefined
				expect(readCacheSync(logger(), cache, path, false, requireBytecode)).toBe(expected)
				expect(await readCache(logger(), cache, path, false, requireBytecode)).toBe(expected)
			}
})
it('every requested subset is a hit exactly when the cached output mask covers it', async () => {
	for (let available = 0; available < 4; available++)
		for (let requested = 0; requested < 4; requested++) {
			const value = {
				...snapshot(available & 2 ? { bytecode: { object: '66' } } : {}),
				asts: available & 1 ? asts : {},
			}
			const cache = probe(value)
			const expected = (available & requested) === requested ? value : undefined
			const args = [logger(), cache, path, Boolean(requested & 1), Boolean(requested & 2)] as const
			expect(readCacheSync(...args)).toBe(expected)
			expect(await readCache(...args)).toBe(expected)
		}
})
it('all output formats obey the artifact and generated file write table', async () => {
	for (const format of ['dts', 'mjs', 'ts', 'cjs'] as const)
		for (const persist of flags) {
			const cache = probe()
			const args = [logger(), cache, snapshot(), 'generated', path, format, persist, 'fp'] as const
			await writeCache(...args)
			writeCacheSync(...args)
			const expected = [Number(persist), Number(format === 'dts'), Number(format === 'mjs')]
			expect([cache.writeArtifacts, cache.writeDts, cache.writeMjs].map((f) => f.mock.calls.length)).toEqual(expected)
			expect(
				[cache.writeArtifactsSync, cache.writeDtsSync, cache.writeMjsSync].map((f) => f.mock.calls.length),
			).toEqual(expected)
		}
})
it('every selection, project mode and version combination has its own reusable identity', () => {
	const ids = new Set<string>()
	for (const ast of flags)
		for (const bytes of flags)
			for (const foundryProject of flags)
				for (const version of ['0.8.38', '0.8.39']) {
					const compiler = { ...solc, version } as Parameters<typeof createCompileFingerprint>[1]
					const fp = createCompileFingerprint({ ...defaultConfig, foundryProject }, compiler, ast, bytes)
					expect(JSON.parse(fp).outputSelection).toMatchObject({ includeAst: ast, includeBytecode: bytes })
					ids.add(fp)
				}
	expect(ids.size).toBe(16)
})
it('every permutation of three import edges matches only the original declaration order', () => {
	const orders = ['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA']
	for (const declared of orders)
		for (const cached of orders) {
			const rawCode = [...declared].map((name) => `import "./${name}.sol";`).join('\n')
			const importedIds = [...cached].map((name) => resolve(`${name}.sol`).replaceAll('\\', '/'))
			const graph = { [path]: { id: path, rawCode, code: null, importedIds } }
			expect(runSync(hasCurrentImports(graph, defaultConfig, true))).toBe(declared === cached)
		}
})
it('a three-edge chain is current only when every recorded edge still agrees', () => {
	for (let mask = 0; mask < 8; mask++) {
		const graph = Object.fromEntries(
			[0, 1, 2].map((i) => {
				const id = resolve(`M${i}.sol`).replaceAll('\\', '/')
				const target = mask & (1 << i) ? 'Old' : `M${i + 1}`
				return [
					id,
					{
						id,
						rawCode: `import "./M${i + 1}.sol";`,
						code: null,
						importedIds: [resolve(`${target}.sol`).replaceAll('\\', '/')],
					},
				]
			}),
		)
		expect(runSync(hasCurrentImports(graph, defaultConfig, true))).toBe(mask === 0)
	}
})
