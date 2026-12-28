import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, bench } from 'vitest'
import { adapter, native } from '../src/testing-utils.adapter.js'

const budget = { time: 100, iterations: 4, warmupTime: 15, warmupIterations: 1, throws: true }
const plugin = adapter('rspack')
const host = adapter('rollup')
let root: string
let importer: string
let first: string
let last: string
let plain: string
const files: string[] = []
const hooks = native(async (path) => ({ path, errors: [], namespace: 'file', external: false }))
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'adapter-routes-'))
	mkdirSync(join(root, 'src'))
	importer = join(root, 'src', 'index.ts')
	first = join(root, 'First.sol')
	last = join(root, 'Last.sol')
	plain = join(root, 'Plain.sol')
	for (const id of [first, last, plain]) writeFileSync(id, 'contract Entry {}')
	writeFileSync(`${first}.ts`, 'export {}')
	writeFileSync(`${last}.cjs`, 'module.exports = {}')
	writeFileSync(`${plain}.d.ts`, 'export {}')
	for (let i = 0; i < 24; i++) {
		const path = join(root, `Entry${i}.sol`)
		writeFileSync(path, 'contract Entry {}')
		if (i % 2 === 0) writeFileSync(`${path}.js`, 'export {}')
		files.push(path)
	}
})
afterAll(() => {
	if (root) rmSync(root, { recursive: true, force: true })
})

bench(
	'first matching runtime via an absolute module ID',
	async () => {
		if ((await plugin.resolveId.call({}, first)) !== `${first}.ts`) throw new Error('missing TS sidecar')
	},
	budget,
)
bench(
	'last matching runtime via importer-relative fallback',
	async () => {
		if ((await plugin.resolveId.call({}, '../Last.sol', importer)) !== `${last}.cjs`)
			throw new Error('missing CommonJS sidecar')
	},
	budget,
)
bench(
	'declaration-only fallback after checking every runtime extension',
	async () => {
		if ((await plugin.resolveId.call({}, plain)) !== null) throw new Error('unexpected runtime')
	},
	budget,
)
bench(
	'resolve a host alias and then select its runtime',
	async () => {
		const hit = await host.resolveId.call({ resolve: async () => ({ id: first }) }, '@art/First.sol', importer)
		if (hit !== `${first}.ts`) throw new Error('incorrect alias target')
	},
	budget,
)
bench(
	'native esbuild resolution against the last sidecar candidate',
	async () => {
		const hit = await hooks.sidecar.invoke({
			path: last,
			importer,
			resolveDir: root,
			kind: 'import-statement',
			namespace: 'file',
		})
		if (hit?.path !== `${last}.cjs`) throw new Error('incorrect esbuild path')
	},
	budget,
)
bench(
	'dispatch a mixed batch of 24 eligible and redirected files',
	async () => {
		const results = await Promise.all(files.map((id) => plugin.resolveId.call({}, id)))
		if (!results.every((result, i) => result === (i % 2 === 0 ? `${files[i]}.js` : null)))
			throw new Error('incorrect batch routing')
	},
	budget,
)
bench(
	'resolve an aliased contract package from the project manifest',
	async () => {
		const resolved = await host.resolveId.call(
			{ resolve: async (_, from) => ({ id: from! }) },
			'@tevm/contract',
			undefined,
		)
		if (typeof resolved !== 'object' || resolved?.id !== join(process.cwd(), 'package.json'))
			throw new Error('incorrect project anchor')
	},
	budget,
)
