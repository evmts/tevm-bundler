import { resolve } from 'node:path'
import { defaultConfig } from '@tevm/config'
import { runPromise, runSync } from 'effect/Effect'
import solc from 'solc'
import { afterAll, beforeAll, bench } from 'vitest'
import { createCompileFingerprint } from '../src/createCompileFingerprint.js'
import { hasCurrentImports } from '../src/hasCurrentImports.js'
import { resolveCacheKey } from '../src/resolveCacheKey.js'
import { project } from '../src/testing-utils.project.js'

const budget = { time: 170, warmupTime: 40, warmupIterations: 2, iterations: 6, throws: true }
const compiler = solc as Parameters<typeof createCompileFingerprint>[1]
const config = {
	...defaultConfig,
	remappings: Object.fromEntries(Array.from({ length: 128 }, (_, i) => [`module${128 - i}/`, `lib/${i}/`])),
}
const path = (i: number) => resolve(`project/Item${i}.sol`).replaceAll('\\', '/')
const ids = Array.from({ length: 64 }, (_, i) => path(i))
const graph = Object.fromEntries(
	ids.map((id, i) => [id, { id, rawCode: `import "./Item${i + 1}.sol";`, code: null, importedIds: [path(i + 1)] }]),
)
const stale = { ...graph, [path(63)]: { ...graph[path(63)]!, importedIds: [path(99)] } }
let p: ReturnType<typeof project>
let client: ReturnType<typeof p.open>
beforeAll(() => {
	p = project()
	p.write('contract Entry { function total() external pure returns (uint) { return 17; } }')
	client = p.open()
	client.resolveDtsSync(p.entry, p.root, true, true)
	client.resolveEsmModuleSync(p.entry, p.root, true, true)
	if (p.builds() !== 1) throw new Error('cache setup did not reuse artifacts')
})
afterAll(async () => {
	await p.dispose()
})
bench(
	'normalize and serialize 128 remapping entries',
	() => {
		const fp = createCompileFingerprint(config, compiler, true, true)
		if (!fp.includes('"module128/":"lib/0/"') || !fp.includes('"version":2')) throw new Error('missing compile inputs')
	},
	budget,
)
bench(
	'resolve a batch of 64 local cache keys',
	() => {
		for (let i = 0; i < ids.length; i++)
			if (resolveCacheKey(`./Item${i}.sol`, resolve('project')) !== ids[i]) throw new Error('incorrect entry key')
	},
	budget,
)
bench(
	'check a current 64-edge import chain synchronously',
	() => {
		if (!runSync(hasCurrentImports(graph, defaultConfig, true))) throw new Error('unexpected miss')
	},
	budget,
)
bench(
	'detect a changed tail edge through asynchronous import checks',
	async () => {
		if (await runPromise(hasCurrentImports(stale, defaultConfig, false))) throw new Error('stale hit')
	},
	budget,
)
bench(
	'warm TypeScript projection from a shared AST and bytecode cache',
	() => {
		const result = client.resolveTsModuleSync(p.entry, p.root, true, true)
		if (!result.code.includes(' as const') || !result.asts?.[p.entry] || p.builds() !== 1)
			throw new Error('unexpected TS output')
	},
	budget,
)
bench(
	'warm CommonJS projection with cached creation code',
	async () => {
		const result = await client.resolveCjsModule(p.entry, p.root, true, true)
		if (!result.code.includes('module.exports.Entry') || !result.code.includes('"bytecode": "0x') || p.builds() !== 1)
			throw new Error('unexpected CJS output')
	},
	budget,
)
bench(
	'concurrent declaration and ESM hits on one artifact',
	async () => {
		const [types, js] = await Promise.all([
			client.resolveDts(p.entry, p.root, true, true),
			client.resolveEsmModule(p.entry, p.root, true, true),
		])
		if (
			!types.code.includes('export const Entry: Contract') ||
			!js.code.includes('export const Entry =') ||
			p.builds() !== 1
		)
			throw new Error('unexpected cache miss')
	},
	budget,
)
