import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, bench } from 'vitest'
import { requirejsFileAccessObject as fs, requirejsPluginTevm } from '../src/index.js'

const options = { time: 100, iterations: 2, warmupTime: 15, warmupIterations: 1, throws: true }
let root: ReturnType<typeof mkdtempDisposableSync>
const plugin = requirejsPluginTevm()
const toUrl = (name: string) => join(root.path, name)
const source = 'define([],()=>42)'
const large = `${'// λ'.repeat(16384)}\n${source}`
const names = Array.from({ length: 8 }, (_, i) => `Side${i}.sol`)
const read = async (name: string, expected: string) => {
	let calls = 0
	await plugin.load(
		name,
		{ toUrl },
		{
			fromText: (text) => {
				if (text !== expected) throw new Error(`Wrong sidecar for ${name}`)
				calls++
			},
			error: (error) => {
				throw error
			},
		},
		{},
	)
	if (calls !== 1) throw new Error('Expected one delivery')
}

beforeAll(async () => {
	root = mkdtempDisposableSync(join(tmpdir(), 'tevm-amd-bench-'))
	for (const ext of ['ts', 'js', 'mjs', 'cjs'])
		fs.writeFileSync(toUrl(`Priority.sol.${ext}`), ext === 'ts' ? source : 'unused')
	fs.writeFileSync(toUrl('Only.sol.cjs'), source)
	fs.writeFileSync(toUrl('Large.sol.js'), large)
	for (const name of names) fs.writeFileSync(toUrl(`${name}.js`), source + name)
	await read('Priority.sol', source)
})
afterAll(() => root?.[Symbol.dispose]())

bench(
	'resolve four existing candidates and deliver only the TypeScript winner',
	async () => {
		await read('Priority.sol', source)
	},
	options,
)
bench(
	'deliver a CommonJS sidecar after three negative probes',
	async () => {
		await read('Only.sol', source)
	},
	options,
)
bench(
	'read a large generated Unicode module through the loader',
	async () => {
		await read('Large.sol', large)
	},
	options,
)
bench(
	'deliver eight distinct module requests concurrently on a shared loader',
	async () => {
		await Promise.all(names.map((name) => read(name, source + name)))
	},
	options,
)
bench(
	'read a generated module synchronously through the adapter',
	() => {
		if (fs.readFileSync(toUrl('Large.sol.js'), 'utf8') !== large) throw new Error('Sync mismatch')
	},
	options,
)
bench(
	'read a generated module asynchronously through the adapter',
	async () => {
		if ((await fs.readFile(toUrl('Large.sol.js'), 'utf8')) !== large) throw new Error('Async mismatch')
	},
	options,
)
bench(
	'probe a missing executable candidate through the adapter',
	async () => {
		if (await fs.exists(toUrl('Only.sol.ts'))) throw new Error('Unexpected hit')
	},
	options,
)
